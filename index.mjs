import { defineTool, ToolArgsError, validateArgs } from '@deepseek-ai/dsh-tools';
import { HarnessError } from '@deepseek-ai/dsh-error';
import canvas, { cachedAssignments } from './services/canvas.mjs';
import todo from './services/todo.mjs';
import { campusCommand } from './commands.mjs';
import community, { changes as communityChanges } from './services/community.mjs';
import teaching from './services/teaching.mjs';
import mail from './services/mail.mjs';
import pan, { changes as panChanges } from './services/pan.mjs';
import { createIO, ServiceError } from './runtime.mjs';
import { accountManager, accountPath } from './accounts.mjs';
import {
  buildCatalog,
  buildSystemGuidance,
  describeOperation,
  formatSignature,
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
  'sjtu_save_todo',
  'sjtu_remove_todo',
  'sjtu_link_shuiyuan_topic',
  'sjtu_link_canvas_source',
]);

function toolkit(signal, accounts) {
  const io = createIO(signal, accounts.config());
  io.cachedAssignments = () => cachedAssignments(io);
  io.mailCache = accounts.mailCache;
  io.classroomCache = accounts.classroomCache;
  return io;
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

function validateOperationArgs(entry, opArgs) {
  if (!isPlainObject(opArgs)) {
    throw new ToolArgsError(['args 必须是对象。', `参数格式：${formatSignature(entry)}`]);
  }
  const spec = entry.spec;
  const unknown = Object.keys(opArgs).filter((key) => !Object.hasOwn(spec.parameters, key));
  if (unknown.length > 0) {
    throw new ToolArgsError([
      `请仅传入工具声明的参数（未知：${unknown.join(', ')}）。`,
      `参数格式：${formatSignature(entry)}`,
    ]);
  }
  const violations = validateArgs(spec.parameters, opArgs);
  if (violations.length > 0) {
    throw new ToolArgsError([...violations, `参数格式：${formatSignature(entry)}`]);
  }
}

async function runOperation(ctx, accounts, entry, opArgs, exec) {
  const { agent, callId, signal } = exec;
  signal.throwIfAborted();
  validateOperationArgs(entry, opArgs);
  const needsApproval = entry.approval || opArgs.directory !== undefined;
  if (needsApproval) {
    const approval = ctx.get('approval');
    if (!approval || !agent) {
      throw new CampusError('缺少交互审批通道，未执行操作。', 'APPROVAL_UNAVAILABLE');
    }
    const decision = await approval.request({
      agent,
      toolName: entry.legacyName,
      callId,
      signal,
      reason: `确认执行交大操作 ${entry.legacyName}？${entry.spec.description}\n${JSON.stringify(opArgs, null, 2)}`,
    });
    signal.throwIfAborted();
    if (decision !== 'allowed-once') {
      throw new CampusError('未获本次授权，未执行操作。', 'APPROVAL_REJECTED');
    }
  }
  try {
    const result = await entry.spec.run(opArgs, toolkit(signal, accounts));
    signal.throwIfAborted();
    // JSON transport drops optional undefined fields before dsh's lossless output check.
    return JSON.parse(JSON.stringify(result));
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ServiceError) throw new CampusError(error.message, 'SJTU_SERVICE');
    throw new CampusError(
      needsApproval
        ? '操作结果未知，请先在原站核对，避免重复提交。'
        : '无法完成查询，请检查网络、会话和站点权限。',
      'SJTU_REQUEST',
    );
  }
}

function registerFlat(ctx, entry, accounts) {
  const { spec, approval, legacyName } = entry;
  ctx.tools.register(
    defineTool({
      name: legacyName,
      parameters: spec.parameters,
      description: spec.description + (approval ? ' 需要用户逐次审批。' : ''),
      output: {
        schema: { type: 'object', properties: {}, additionalProperties: true },
        render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      isConcurrencySafe: (args) => entry.concurrencySafe && args?.directory === undefined,
      presentCall: (args) => ({
        card: 'generic',
        title: `交大 · ${entry.domain}/${entry.op}`,
        kind: approval ? 'edit' : 'read',
        ...(args && Object.keys(args).length ? { rawInput: args } : {}),
      }),
      execute: (args, exec) => runOperation(ctx, accounts, entry, args, exec),
    }),
  );
}

function registerCompact(ctx, catalog, accounts) {
  const domainIds = catalog.activeDomains.map((domain) => domain.id);
  const helpParams = {
    domain: {
      type: 'string',
      enum: domainIds,
      description: '查看指定域的使用约定与操作签名。',
    },
    op: {
      type: 'string',
      description: '查看单个操作的完整参数 Schema。',
    },
    query: {
      type: 'string',
      description: '按关键词搜索操作名或描述。',
    },
    schema: {
      type: 'boolean',
      description: '为 domain/query 结果附带完整参数 Schema，默认 false。',
    },
  };

  function runHelp(helpArgs) {
    if (!isPlainObject(helpArgs)) {
      throw new ToolArgsError(['help 的 args 必须是对象，支持 { domain?, op?, query?, schema? }。']);
    }
    const unknown = Object.keys(helpArgs).filter((key) => !Object.hasOwn(helpParams, key));
    if (unknown.length > 0) {
      throw new ToolArgsError([
        `help 仅支持参数 domain、op、query、schema（未知：${unknown.join(', ')}）。`,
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
          `未知操作 "${helpArgs.op}"。${suggestions.length ? `候选：${suggestions.join(', ')}。` : ''}`,
        ]);
      }
      return describeOperation(entry, { schema: true });
    }
    if (helpArgs.domain !== undefined) {
      const meta = catalog.activeDomains.find((domain) => domain.id === helpArgs.domain);
      if (!meta) {
        throw new ToolArgsError([`未知域 "${helpArgs.domain}"。可选：${domainIds.join(', ')}。`]);
      }
      const ops = catalog.byDomain.get(helpArgs.domain) ?? [];
      return {
        domain: meta.id,
        skill: meta.skill,
        label: meta.label,
        guide: catalog.domainGuide(meta.id),
        operations: ops.map((entry) => describeOperation(entry, { schema: includeSchema })),
      };
    }
    if (helpArgs.query !== undefined) {
      const matches = catalog.search(helpArgs.query);
      return {
        query: helpArgs.query,
        count: matches.length,
        operations: matches.map((entry) => describeOperation(entry, { schema: includeSchema })),
      };
    }
    const systemOps = catalog.byDomain.get('system') ?? [];
    return {
      status: accounts.config().status(),
      domains: catalog.activeDomains.map((domain) => ({
        id: domain.id,
        skill: domain.skill,
        label: domain.label,
        description: domain.description,
        count: catalog.byDomain.get(domain.id)?.length ?? 0,
      })),
      system: systemOps.map((entry) => describeOperation(entry, { schema: false })),
      tip: '先加载对应 sjtu-<域> 技能或调用 sjtu({ op: "help", args: { domain } })，再用 sjtu({ op, args }) 执行。',
    };
  }

  ctx.tools.register(
    defineTool({
      name: 'sjtu',
      description:
        '上海交通大学校园服务统一入口（课表、成绩、Canvas、课堂视频、开课大纲、jCourse、水源、邮箱、云盘、待办）。传 op="help" 查状态、域约定、操作签名或完整 Schema；先通过 sjtu-<域> 技能或 help 获取参数后再执行。多个只读操作可并行调用。',
      parameters: {
        op: {
          type: 'string',
          required: true,
          description: '操作名（如 help、status、grades、online_schedule、canvas/courses 或 sjtu_*）。',
        },
        args: {
          type: 'object',
          additionalProperties: true,
          description: '操作参数对象；op="help" 支持 { domain?, op?, query?, schema? }。无参数可省略。',
        },
      },
      output: {
        schema: { type: 'object', properties: {}, additionalProperties: true },
        render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      isConcurrencySafe: (input) => {
        if (isHelpOp(input?.op)) return true;
        const entry = catalog.resolve(input?.op);
        return Boolean(entry && entry.concurrencySafe && input?.args?.directory === undefined);
      },
      presentCall: (input) => {
        if (isHelpOp(input?.op)) {
          const a = input?.args;
          return {
            card: 'generic',
            title: a?.op
              ? `交大帮助 · ${a.op}`
              : a?.domain
                ? `交大帮助 · ${a.domain}`
                : a?.query
                  ? `交大帮助 · ${a.query}`
                  : '交大帮助 · 总览',
            kind: 'read',
          };
        }
        const entry = catalog.resolve(input?.op);
        return {
          card: 'generic',
          title: entry ? `交大 · ${entry.domain}/${entry.op}` : `交大 · ${input?.op ?? ''}`,
          kind: entry?.approval ? 'edit' : 'read',
          ...(input?.args && Object.keys(input.args).length ? { rawInput: input.args } : {}),
        };
      },
      async execute(input, exec) {
        exec.signal.throwIfAborted();
        const unknown = Object.keys(input).filter((key) => key !== 'op' && key !== 'args');
        if (unknown.length > 0) {
          throw new ToolArgsError([`请仅传入 op 和 args（未知：${unknown.join(', ')}）。`]);
        }
        if (isHelpOp(input.op)) return runHelp(input.args ?? {});
        const entry = catalog.resolve(input.op);
        if (!entry) {
          const suggestions = catalog.suggest(input.op);
          throw new ToolArgsError([
            `未知操作 "${input.op}"。${suggestions.length ? `候选：${suggestions.join(', ')}。` : ''}可用 sjtu({ op: "help" }) 查看全部域与操作。`,
          ]);
        }
        return runOperation(ctx, accounts, entry, input.args ?? {}, exec);
      },
    }),
  );
}

function registerGuidance(ctx, domainIds, toolMode) {
  ctx.inject?.(['systemPrompt'], (scope) => {
    const dispose = scope.systemPrompt.section({
      name: 'dsh-sjtu:guidance',
      order: 2150,
      interpolate: false,
      text: buildSystemGuidance(domainIds, toolMode),
    });
    return () => {
      dispose?.();
    };
  });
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

  const local = [status, ...canvas, ...teaching, ...community, ...mail, ...pan, ...todo];
  const rawEntries = [
    ...local.map((spec) => ({ spec, approval: APPROVAL_OPS.has(spec.name) })),
    ...[...communityChanges, ...panChanges].map((spec) => ({ spec, approval: true })),
  ];
  const catalog = buildCatalog(rawEntries);
  if (toolMode === 'compact') {
    registerCompact(ctx, catalog, accounts);
    ctx.inject?.(['skills'], (scope) => {
      scope.skills.registerProvider(() => catalog.skillProvider());
    });
  } else {
    for (const entry of catalog.entries) registerFlat(ctx, entry, accounts);
  }
  registerGuidance(
    ctx,
    catalog.activeDomains.map((domain) => domain.id),
    toolMode,
  );
  ctx.inject?.(['commands'], (scope) => {
    scope.commands.register(campusCommand(local, (signal) => toolkit(signal, accounts)));
  });
}
