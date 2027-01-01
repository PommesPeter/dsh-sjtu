// SJTU integrations adapted for DSH on 2026-12-22 from https://github.com/Chang-Yo/Dela (0594b35).
// Original code copyright its authors and contributors. GPL-3.0-or-later, see LICENSE.
import { defineTool, ToolArgsError, validateArgs } from '@deepseek-ai/dsh-tools';
import { HarnessError } from '@deepseek-ai/dsh-error';
import canvas, { cachedAssignments, cachedAssignmentsState } from './services/canvas.mjs';
import resources, { exposeResources } from './services/resources.mjs';
import overview from './services/course-context.mjs';
import todo from './services/todo.mjs';
import { campusCommand } from './commands.mjs';
import community, { changes as communityChanges } from './services/community.mjs';
import teaching from './services/teaching.mjs';
import mail from './services/mail.mjs';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import pan, { changes as panChanges, captureUploadSnapshot, verifyUploadMetadata } from './services/pan.mjs';
import { createIO, home, ServiceError } from './runtime.mjs';
import { accountManager, accountPath } from './accounts.mjs';
import { installAnswerGuard } from './services/answer-guard.mjs';
import {
  buildCatalog,
  buildSystemGuidance,
  describeOperation,
  formatSignature,
  localizeParameters,
  normalizeLang,
  operationDescription,
} from './catalog.mjs';

export const name = 'dsh-sjtu';
export const inject = ['tools'];

const status = {
  name: 'sjtu_status',
  description: '查看上海交通大学各校园服务在本机的配置状态。无网络请求，不显示凭据。',
  parameters: {},
  run: (_, io) => io.status(),
};

const APPROVAL_OPS = new Set([
  'sjtu_view_document_page',
  'sjtu_export_resource',
  'sjtu_save_todo',
  'sjtu_set_todo_completed',
  'sjtu_remove_todo',
  'sjtu_link_shuiyuan_topic',
  'sjtu_link_canvas_source',
]);

function toolkit(signal, accounts, configOverride) {
  const io = createIO(signal, configOverride ?? accounts.config());
  io.cachedAssignments = () => cachedAssignments(io);
  io.cachedAssignmentsState = () => cachedAssignmentsState(io);
  io.mailCache = accounts.mailCache;
  io.classroomCache = accounts.classroomCache;
  io.canvasActivityCache = accounts.canvasActivityCache;
  io.courseSearches = accounts.courseSearches;
  return io;
}

function approvalServices(entry, args) {
  if (entry.op === 'campus_brief' || entry.op === 'course_context')
    return args.includeMail ? ['canvas', 'campus', 'mail'] : ['canvas', 'campus'];
  if (entry.domain === 'resources' || args.attachmentRefs) {
    const services = new Set(args.attachmentRefs ? ['mail'] : []);
    for (const ref of args.attachmentRefs ?? [args.ref]) {
      if (ref?.type === 'canvas') services.add('canvas');
      else if (ref?.type === 'mail' || ref?.type === 'attachment') services.add('mail');
      else if (ref?.type === 'pan') services.add('campus');
      else return ['mail', 'campus', 'canvas'];
    }
    return [...services];
  }
  if (entry.domain === 'todo' || entry.domain === 'system') return [];
  if (entry.domain === 'jcourse') return entry.op.startsWith('jcourse_') ? ['jcourse'] : ['campus'];
  if (entry.domain === 'shuiyuan') return ['shuiyuan'];
  if (entry.domain === 'canvas') return ['canvas'];
  if (entry.domain === 'mail') return ['mail'];
  if (entry.domain === 'classroom') return ['campus', 'canvas'];
  if (entry.domain === 'pan' || entry.domain === 'academics') return ['campus'];
  if (entry.domain === 'curriculum')
    return entry.op === 'jwc_notices' || entry.op === 'jwc_notice' ? [] : ['campus'];
  return [];
}

function formatApprovalBinding(snapshot, en) {
  if (!snapshot?.services?.length) return '';
  const summary = snapshot.services
    .map((s) =>
      en
        ? `${s.service} (${s.configured ? 'bound' : 'unbound'})`
        : `${s.service}（${s.configured ? '已绑定' : '未绑定'}）`,
    )
    .join(', ');
  return en ? `\nBinding: ${summary}` : `\n账号绑定：${summary}`;
}

function operationKind(entry, opArgs) {
  return entry && (entry.approval || entry.mutates || opArgs?.directory !== undefined) ? 'edit' : 'read';
}

function renderResult(op, value) {
  const blocks = [{ type: 'text', text: JSON.stringify(value) }];
  if (op === 'view_document_page' && value.image?.attachmentId)
    blocks.push({ type: 'image', attachment: value.image });
  return blocks;
}

async function pageImageSaver(ctx, exec, io) {
  const attachments = ctx.get('attachments');
  const llm = ctx.get('llm');
  const route = exec.agent?.session?.requestHeader?.()?.config;
  const provider = route?.provider ?? exec.agent?.options?.provider;
  const modelId = route?.model ?? exec.agent?.options?.model;
  if (!attachments?.saveImage || !llm?.resolveModelInfo || !provider || !modelId)
    io.fail('当前 DSH 无可用图片通道，请改用文字或本机 OCR。', 'SJTU_IMAGE_UNAVAILABLE');
  if (attachments.imageLimits?.mediaTypes && !attachments.imageLimits.mediaTypes.includes('image/png'))
    io.fail('当前 DSH 不接受 PNG，请使用文字或本机 OCR。', 'SJTU_IMAGE_UNAVAILABLE');
  const model = await llm.resolveModelInfo(provider, modelId, exec.signal);
  if (!model?.inputModalities?.includes('image'))
    io.fail('当前模型不支持图片，请选择视觉模型或使用本机 OCR。', 'SJTU_IMAGE_UNAVAILABLE');
  return async (data, name) => {
    io.checkBinding();
    try {
      return await attachments.saveImage({ data, name, mediaType: 'image/png' });
    } catch {
      exec.signal.throwIfAborted();
      io.fail('当前 DSH 无法保存此页图片，请缩小选区或使用 OCR。', 'SJTU_IMAGE_UNAVAILABLE');
    }
  };
}

class CampusError extends HarnessError {}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isHelpOp(op) {
  if (typeof op !== 'string') return false;
  const normalized = op.trim().toLowerCase();
  return normalized === 'help' || normalized === 'sjtu_help';
}

function detectLocale(settingsService) {
  if (process.env.SJTU_LOCALE) return normalizeLang(process.env.SJTU_LOCALE);
  try {
    const entries = settingsService?.describe?.();
    if (Array.isArray(entries)) {
      const localeEntry = entries.find((item) => item?.ns === 'locale');
      const pref = localeEntry?.value?.preference;
      if (typeof pref === 'string' && pref.trim()) return normalizeLang(pref);
    }
  } catch {
    // Fall back to system locale when settings is unavailable.
  }
  const fallback =
    process.env.LC_ALL ||
    process.env.LC_MESSAGES ||
    process.env.LANG ||
    Intl.DateTimeFormat().resolvedOptions().locale ||
    'en';
  return normalizeLang(fallback);
}

function createLocaleTracker(ctx, onChange) {
  let settingsService;
  let current = detectLocale(undefined);
  const sync = () => {
    const next = detectLocale(settingsService);
    if (next === current) return;
    current = next;
    onChange(next);
  };
  ctx.inject?.(['settings'], (scope) => {
    settingsService = scope.settings;
    sync();
    const offUpdate = scope.on?.('settings/document-updated', (ns) => {
      if (ns === 'locale') sync();
    });
    const offReload = scope.on?.('app-boot/config-reload', sync);
    return () => {
      settingsService = undefined;
      if (typeof offUpdate === 'function') offUpdate();
      if (typeof offReload === 'function') offReload();
    };
  });
  return {
    get: () => {
      if (process.env.SJTU_LOCALE) return normalizeLang(process.env.SJTU_LOCALE);
      return current;
    },
    sync,
  };
}

function validateOperationArgs(entry, opArgs, lang) {
  const en = normalizeLang(lang) === 'en';
  const usageLabel = en ? 'Usage' : '参数格式';
  if (!isPlainObject(opArgs)) {
    throw new ToolArgsError([
      en ? 'args must be a JSON object.' : 'args 必须是对象。',
      `${usageLabel}: ${formatSignature(entry, lang)}`,
    ]);
  }
  const spec = entry.spec;
  const unknown = Object.keys(opArgs).filter((key) => !Object.hasOwn(spec.parameters, key));
  if (unknown.length > 0) {
    throw new ToolArgsError([
      en
        ? `Only declared parameters are allowed (unknown: ${unknown.join(', ')}).`
        : `请仅传入工具声明的参数（未知：${unknown.join(', ')}）。`,
      `${usageLabel}: ${formatSignature(entry, lang)}`,
    ]);
  }
  const violations = validateArgs(spec.parameters, opArgs);
  if (violations.length > 0) {
    throw new ToolArgsError([...violations, `${usageLabel}: ${formatSignature(entry, lang)}`]);
  }
}

async function runOperation(ctx, accounts, entry, opArgs, exec, lang) {
  const en = normalizeLang(lang) === 'en';
  const { agent, callId, signal } = exec;
  signal.throwIfAborted();
  validateOperationArgs(entry, opArgs, lang);
  const frozenArgs = structuredClone(opArgs);
  const needsApproval = entry.approval || frozenArgs.directory !== undefined;
  let binding;
  let uploadSnapshot;
  if (needsApproval) {
    const approval = ctx.get('approval');
    if (!approval || !agent) {
      throw new CampusError(
        en ? 'Interactive approval channel unavailable; action cancelled.' : '缺少交互审批通道，未执行操作。',
        'APPROVAL_UNAVAILABLE',
      );
    }
    const services = approvalServices(entry, frozenArgs);
    let snapshot = null;
    if (services.length > 0) {
      try {
        snapshot = accounts.captureApproval(services);
      } catch (error) {
        if (error instanceof ServiceError) throw new CampusError(error.message, 'SJTU_SERVICE');
        throw new CampusError(
          en ? 'Unable to read account binding; action cancelled.' : '无法读取账号绑定状态，未执行操作。',
          'SJTU_REQUEST',
        );
      }
    }
    const isPanUpload = entry.legacyName === 'sjtu_pan_upload';
    if (isPanUpload) {
      try {
        uploadSnapshot = await captureUploadSnapshot(frozenArgs.filename, home, signal);
      } catch (err) {
        signal.throwIfAborted();
        uploadSnapshot = { exists: false, error: err instanceof ServiceError ? err.message : null };
      }
    }
    const desc = operationDescription(entry, lang);
    const bindingText = formatApprovalBinding(snapshot, en);
    const decision = await approval.request({
      agent,
      toolName: entry.legacyName,
      callId,
      signal,
      reason: en
        ? `Approve SJTU operation ${entry.legacyName}? ${desc}${bindingText}\n${JSON.stringify(frozenArgs, null, 2)}`
        : `确认执行交大操作 ${entry.legacyName}？${desc}${bindingText}\n${JSON.stringify(frozenArgs, null, 2)}`,
    });
    signal.throwIfAborted();
    if (decision !== 'allowed-once') {
      throw new CampusError(
        en ? 'Approval was not granted; action cancelled.' : '未获本次授权，未执行操作。',
        'APPROVAL_REJECTED',
      );
    }
    if (snapshot && !accounts.verifyApproval(snapshot)) {
      throw new CampusError(
        en
          ? 'Account binding changed, disconnected, or reconnected while awaiting approval; approval invalidated. Please retry.'
          : '审批等待期间账号绑定已变更、注销或重新连接，本次审批已失效，请重新发起操作。',
        'APPROVAL_INVALIDATED',
      );
    }
    if (isPanUpload) {
      if (!uploadSnapshot.exists) {
        const nowExists = await lstat(join(home, 'downloads', frozenArgs.filename)).catch(() => null);
        if (nowExists) {
          throw new CampusError(
            en
              ? 'Local file appeared while awaiting approval; approval invalidated. No upload started.'
              : '审批等待期间本机文件发生变化，本次审批已失效，未开始上传。',
            'APPROVAL_INVALIDATED',
          );
        }
        throw new CampusError(uploadSnapshot.error || '下载目录中没有这个文件。', 'SJTU_SERVICE');
      }
      const intact = await verifyUploadMetadata(uploadSnapshot, signal);
      if (!intact) {
        throw new CampusError(
          en
            ? 'Local file changed or was replaced while awaiting approval; approval invalidated. No upload started.'
            : '审批等待期间本机文件已变更或被替换，本次审批已失效，未开始上传。',
          'APPROVAL_INVALIDATED',
        );
      }
    }
    binding = snapshot;
  }
  try {
    // Resolve and consume refs against the same credential generation, even across CLI logouts.
    const usesRefs =
      entry.domain === 'resources' ||
      frozenArgs.attachmentRefs ||
      entry.op === 'campus_brief' ||
      entry.op === 'course_context' ||
      [
        'canvas_materials',
        'canvas_assignment_requirements',
        'search_course_content',
        'refresh_canvas_courses',
        'refresh_canvas_course',
        'refresh_assignments',
        'search_canvas_sources',
        'canvas_read',
        'canvas_assignments',
        'canvas_announcements',
        'canvas_download',
        'pan_list',
        'pan_download',
        'mail_read',
        'mail_search',
        'mail_sync',
        'mail_attachment',
        'download_plan',
        'download_classroom_transcripts',
      ].includes(entry.op);
    if (!binding && usesRefs) {
      binding = accounts.captureApproval(approvalServices(entry, frozenArgs));
    }
    const io = toolkit(signal, accounts, binding?.config);
    io.refs = accounts.resources.bind(io, binding?.services);
    io.checkBinding = (requestSignal = signal) => {
      requestSignal.throwIfAborted();
      if (binding && !accounts.verifyApproval(binding)) io.fail('账号绑定已变更，请重新查询资料。');
    };
    if (uploadSnapshot?.exists) io.uploadSnapshot = uploadSnapshot;
    if (entry.op === 'view_document_page') io.savePageImage = await pageImageSaver(ctx, exec, io);
    const result = await entry.spec.run(structuredClone(frozenArgs), io);
    signal.throwIfAborted();
    if (usesRefs) io.checkBinding();
    const output = await exposeResources(entry.op, frozenArgs, result, io);
    // JSON transport drops optional undefined fields before dsh's lossless output check.
    return JSON.parse(JSON.stringify(output));
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ServiceError) throw new CampusError(error.message, error.code);
    throw new CampusError(
      needsApproval
        ? en
          ? 'Operation outcome unknown; check the source site before retrying.'
          : '操作结果未知，请先在原站核对，避免重复提交。'
        : en
          ? 'Request failed; check network, session, and site permissions.'
          : '无法完成查询，请检查网络、会话和站点权限。',
      'SJTU_REQUEST',
    );
  }
}

function registerFlat(ctx, entry, accounts, getLang) {
  const { spec, approval, legacyName } = entry;
  const lang = getLang();
  const en = lang === 'en';
  const hasConditionalApproval = !approval && Object.hasOwn(spec.parameters ?? {}, 'directory');
  const desc =
    operationDescription(entry, lang) +
    (approval
      ? en
        ? ' Requires one-time approval.'
        : ' 需要用户逐次审批。'
      : hasConditionalApproval
        ? en
          ? ' Requires one-time approval when directory is set.'
          : ' 传入 directory 时需要用户逐次审批。'
        : '');
  return ctx.tools.register(
    defineTool({
      name: legacyName,
      parameters: localizeParameters(spec.parameters, lang),
      description: desc,
      output: {
        schema: { type: 'object', properties: {}, additionalProperties: true },
        render: (_, value) => renderResult(entry.op, value),
      },
      isConcurrencySafe: (args) => entry.concurrencySafe && args?.directory === undefined,
      presentCall: (args) => ({
        card: 'generic',
        title: `${getLang() === 'en' ? 'SJTU' : '交大'} · ${entry.domain}/${entry.op}`,
        kind: operationKind(entry, args),
        ...(args && Object.keys(args).length ? { rawInput: args } : {}),
      }),
      execute: (args, exec) => runOperation(ctx, accounts, entry, args, exec, getLang()),
    }),
  );
}

function registerCompact(ctx, catalog, accounts, getLang) {
  const domainIds = catalog.activeDomains.map((domain) => domain.id);
  const lang = getLang();
  const en = lang === 'en';
  const helpParams = {
    domain: {
      type: 'string',
      enum: domainIds,
      description: en ? 'Show guidelines and signatures for a domain.' : '查看指定域的使用约定与操作签名。',
    },
    op: {
      type: 'string',
      description: en
        ? 'Show the full parameter schema for one operation.'
        : '查看单个操作的完整参数 Schema。',
    },
    query: {
      type: 'string',
      description: en ? 'Search operations by keyword (Chinese or English).' : '按关键词搜索操作名或描述。',
    },
    schema: {
      type: 'boolean',
      description: en
        ? 'Include full parameter schemas in domain/query results.'
        : '为 domain/query 结果附带完整参数 Schema，默认 false。',
    },
  };

  function runHelp(helpArgs) {
    const activeLang = getLang();
    const isEn = activeLang === 'en';
    if (!isPlainObject(helpArgs)) {
      throw new ToolArgsError([
        isEn
          ? 'help args must be an object: { domain?, op?, query?, schema? }.'
          : 'help 的 args 必须是对象，支持 { domain?, op?, query?, schema? }。',
      ]);
    }
    const unknown = Object.keys(helpArgs).filter((key) => !Object.hasOwn(helpParams, key));
    if (unknown.length > 0) {
      throw new ToolArgsError([
        isEn
          ? `help accepts only domain, op, query, schema (unknown: ${unknown.join(', ')}).`
          : `help 仅支持参数 domain、op、query、schema（未知：${unknown.join(', ')}）。`,
      ]);
    }
    const violations = validateArgs(helpParams, helpArgs);
    if (violations.length > 0) throw new ToolArgsError(violations);

    const includeSchema = helpArgs.schema === true;
    if (helpArgs.op !== undefined) {
      const entry = catalog.resolve(helpArgs.op);
      if (!entry) {
        const suggestions = catalog.suggest(helpArgs.op);
        throw new ToolArgsError([
          isEn
            ? `Unknown operation "${helpArgs.op}".${suggestions.length ? ` Suggestions: ${suggestions.join(', ')}.` : ''}`
            : `未知操作 "${helpArgs.op}"。${suggestions.length ? `候选：${suggestions.join(', ')}。` : ''}`,
        ]);
      }
      return describeOperation(entry, { schema: true, lang: activeLang });
    }
    if (helpArgs.domain !== undefined) {
      const meta = catalog.domainMeta(helpArgs.domain, activeLang);
      if (!meta) {
        throw new ToolArgsError([
          isEn
            ? `Unknown domain "${helpArgs.domain}". Available: ${domainIds.join(', ')}.`
            : `未知域 "${helpArgs.domain}"。可选：${domainIds.join(', ')}。`,
        ]);
      }
      const ops = catalog.byDomain.get(helpArgs.domain) ?? [];
      return {
        domain: meta.id,
        skill: meta.skill,
        label: meta.label,
        guide: catalog.domainGuide(meta.id, activeLang),
        operations: ops.map((entry) => describeOperation(entry, { schema: includeSchema, lang: activeLang })),
      };
    }
    if (helpArgs.query !== undefined) {
      const matches = catalog.search(helpArgs.query);
      return {
        query: helpArgs.query,
        count: matches.length,
        operations: matches.map((entry) =>
          describeOperation(entry, { schema: includeSchema, lang: activeLang }),
        ),
      };
    }
    const systemOps = catalog.byDomain.get('system') ?? [];
    return {
      status: accounts.config().status(),
      domains: catalog.activeDomains.map((domain) => ({
        ...catalog.domainMeta(domain.id, activeLang),
        count: catalog.byDomain.get(domain.id)?.length ?? 0,
      })),
      system: systemOps.map((entry) => describeOperation(entry, { schema: false, lang: activeLang })),
      tip: isEn
        ? 'Load the matching sjtu-<domain> skill or call sjtu({ op: "help", args: { domain } }), then invoke sjtu({ op, args }).'
        : '先加载对应 sjtu-<域> 技能或调用 sjtu({ op: "help", args: { domain } })，再用 sjtu({ op, args }) 执行。',
    };
  }

  return ctx.tools.register(
    defineTool({
      name: 'sjtu',
      description: en
        ? 'Unified entry for SJTU campus services (timetable, grades, Canvas, files, classroom recordings, offerings/syllabi, jCourse, Shuiyuan, mail, Pan, todos). Pass op="help" for status, domain guidelines, signatures, or full schemas; load the matching sjtu-<domain> skill first when available. Multiple read-only calls can run in parallel.'
        : '上海交通大学校园服务统一入口（课表、成绩、Canvas、资料、课堂视频、开课大纲、jCourse、水源、邮箱、云盘、待办）。传 op="help" 查状态、域约定、操作签名或完整 Schema；先通过 sjtu-<域> 技能或 help 获取参数后再执行。多个只读操作可并行调用。',
      parameters: {
        op: {
          type: 'string',
          required: true,
          description: en
            ? 'Operation name (e.g., help, status, grades, online_schedule, canvas/courses, or sjtu_*).'
            : '操作名（如 help、status、grades、online_schedule、canvas/courses 或 sjtu_*）。',
        },
        args: {
          type: 'object',
          additionalProperties: true,
          description: en
            ? 'Arguments object; op="help" accepts { domain?, op?, query?, schema? }. Omit when no arguments are needed.'
            : '操作参数对象；op="help" 支持 { domain?, op?, query?, schema? }。无参数可省略。',
        },
      },
      output: {
        schema: { type: 'object', properties: {}, additionalProperties: true },
        render: (input, value) => renderResult(catalog.resolve(input?.op)?.op, value),
      },
      isConcurrencySafe: (input) => {
        if (isHelpOp(input?.op)) return true;
        const entry = catalog.resolve(input?.op);
        return Boolean(entry && entry.concurrencySafe && input?.args?.directory === undefined);
      },
      presentCall: (input) => {
        const isEn = getLang() === 'en';
        if (isHelpOp(input?.op)) {
          const a = input?.args;
          const prefix = isEn ? 'SJTU Help' : '交大帮助';
          const overview = isEn ? 'Overview' : '总览';
          return {
            card: 'generic',
            title: a?.op
              ? `${prefix} · ${a.op}`
              : a?.domain
                ? `${prefix} · ${a.domain}`
                : a?.query
                  ? `${prefix} · ${a.query}`
                  : `${prefix} · ${overview}`,
            kind: 'read',
          };
        }
        const entry = catalog.resolve(input?.op);
        return {
          card: 'generic',
          title: entry
            ? `${isEn ? 'SJTU' : '交大'} · ${entry.domain}/${entry.op}`
            : `${isEn ? 'SJTU' : '交大'} · ${input?.op ?? ''}`,
          kind: operationKind(entry, input?.args),
          ...(input?.args && Object.keys(input.args).length ? { rawInput: input.args } : {}),
        };
      },
      async execute(input, exec) {
        exec.signal.throwIfAborted();
        const isEn = getLang() === 'en';
        const unknown = Object.keys(input).filter((key) => key !== 'op' && key !== 'args');
        if (unknown.length > 0) {
          throw new ToolArgsError([
            isEn
              ? `Only op and args are allowed (unknown: ${unknown.join(', ')}).`
              : `请仅传入 op 和 args（未知：${unknown.join(', ')}）。`,
          ]);
        }
        if (isHelpOp(input.op)) return runHelp(input.args ?? {});
        const entry = catalog.resolve(input.op);
        if (!entry) {
          const suggestions = catalog.suggest(input.op);
          throw new ToolArgsError([
            isEn
              ? `Unknown operation "${input.op}".${suggestions.length ? ` Suggestions: ${suggestions.join(', ')}.` : ''} Use sjtu({ op: "help" }) to list all domains and operations.`
              : `未知操作 "${input.op}"。${suggestions.length ? `候选：${suggestions.join(', ')}。` : ''}可用 sjtu({ op: "help" }) 查看全部域与操作。`,
          ]);
        }
        return runOperation(ctx, accounts, entry, input.args ?? {}, exec, getLang());
      },
    }),
  );
}

export function apply(ctx) {
  const toolMode = process.env.SJTU_TOOL_MODE || 'compact';
  if (toolMode !== 'compact' && toolMode !== 'flat') {
    throw new ServiceError(`不支持的 SJTU_TOOL_MODE：${toolMode}（仅支持 compact 或 flat）。`);
  }
  const accounts = accountManager();
  ctx.effect?.(() => () => accounts.dispose(), 'sjtu: account sessions');
  ctx.inject?.(['connection'], (scope) => {
    scope.connection.fetch.register({
      path: accountPath,
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: accounts.handle,
    });
  });

  const local = [
    status,
    ...overview,
    ...resources,
    ...canvas,
    ...teaching,
    ...community,
    ...mail,
    ...pan,
    ...todo,
  ];
  const rawEntries = [
    ...local.map((spec) => ({ spec, approval: APPROVAL_OPS.has(spec.name) })),
    ...[...communityChanges, ...panChanges].map((spec) => ({ spec, approval: true })),
  ];
  const catalog = buildCatalog(rawEntries);
  const domainIds = catalog.activeDomains.map((domain) => domain.id);

  let toolDisposers = [];
  let commandDisposer;
  let commandScope;
  let skillControl;

  const disposeAll = (list) => {
    for (const dispose of list) {
      if (typeof dispose === 'function') dispose();
    }
  };

  let locale;
  const getLang = () => (locale ? locale.get() : detectLocale(undefined));
  installAnswerGuard(ctx, catalog, getLang);

  const mountTools = () => {
    disposeAll(toolDisposers);
    toolDisposers =
      toolMode === 'compact'
        ? [registerCompact(ctx, catalog, accounts, getLang)]
        : catalog.entries.map((entry) => registerFlat(ctx, entry, accounts, getLang));
  };

  const mountCommand = () => {
    if (!commandScope) return;
    if (typeof commandDisposer === 'function') commandDisposer();
    commandDisposer = commandScope.commands.register(
      campusCommand(
        local,
        (signal, action, args) => {
          const services =
            action === 'today' || action === 'week'
              ? approvalServices({ op: 'campus_brief' }, args)
              : action === 'todos'
                ? ['canvas']
                : [];
          if (!services.length) return toolkit(signal, accounts);
          const snapshot = accounts.captureApproval(services);
          const io = toolkit(signal, accounts, snapshot.config);
          // Slash commands render plain text. Use the captured mail identity without issuing references.
          if (services.includes('mail'))
            io.mailOwner = accounts.resources.bind(io, snapshot.services).owner('mail');
          io.checkBinding = () => {
            signal?.throwIfAborted();
            if (!accounts.verifyApproval(snapshot)) io.fail('账号绑定已变更，请重新查询。');
          };
          return io;
        },
        getLang,
      ),
    );
  };

  locale = createLocaleTracker(ctx, () => {
    mountTools();
    mountCommand();
    skillControl?.invalidate?.();
    ctx.emit?.('system-prompt/change');
  });

  mountTools();
  ctx.effect?.(() => () => disposeAll(toolDisposers), 'sjtu: tools');

  if (toolMode === 'compact') {
    ctx.inject?.(['skills'], (scope) => {
      return scope.skills.registerProvider((control) => {
        skillControl = control;
        return catalog.skillProvider(getLang);
      });
    });
  }

  ctx.inject?.(['systemPrompt'], (scope) => {
    const dispose = scope.systemPrompt.section({
      name: 'dsh-sjtu:guidance',
      order: 2150,
      interpolate: false,
      text: () => buildSystemGuidance(domainIds, toolMode, getLang()),
    });
    return () => {
      if (typeof dispose === 'function') dispose();
    };
  });

  ctx.inject?.(['commands'], (scope) => {
    commandScope = scope;
    mountCommand();
    return () => {
      if (typeof commandDisposer === 'function') commandDisposer();
      commandDisposer = undefined;
      commandScope = undefined;
    };
  });
}
