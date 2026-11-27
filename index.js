// dsh-disk-clean — Host-only Agent tool plugin.
// Turns the "clean C drive" playbook into a scan -> plan -> confirm -> apply flow.
// No UI, no subprocess, no network. All paths come from the fixed target catalogue.

import { randomUUID } from 'node:crypto';
import { applyTargets, scanAll, toGB } from './engine.js';
import { TARGETS } from './targets.js';

export const name = 'dsh-disk-clean';
export const inject = ['tools'];

const TEXT_OUTPUT = {
  schema: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
    additionalProperties: false,
  },
  render: (_args, value) => [
    { type: 'text', text: typeof value?.text === 'string' ? value.text : JSON.stringify(value) },
  ],
};

const textResult = (text) => ({ text });

const GUIDANCE = `本机已安装 dsh-disk-clean 插件（C 盘清理工具）。当用户要求清理 C 盘、释放磁盘空间、查看占用或"确保空闲空间大于 X G"时：
- 先调用 disk_scan（只读）拿到各盘空闲空间与可安全清理项清单。
- 再调用 disk_plan 生成方案：可传 targetIds 指定项目，或传 desiredFreeGB 让插件按缺口自动挑选；方案会返回一个 confirmToken。
- 必须把方案展示给用户并取得明确同意后，才调用 disk_apply 并传入 confirmToken 与 confirm:true。没有令牌或 confirm 不为 true 时绝不执行任何删除。
- 该插件只能删除白名单内的缓存/临时/更新包/着色器缓存，不碰聊天记录、书签、密码、文档与用户生成文件；不删除 pagefile/系统还原点，也不做 WSL 迁移或程序卸载。
- 清理项默认只清缓存；涉及"卸载程序/迁移 WSL/删除游戏或聊天数据"等不在白名单内的操作，用普通工具手工处理，不要试图绕过本插件。`;

export function apply(ctx) {
  let tools;
  try {
    tools = ctx.get?.('tools');
  } catch {
    tools = undefined;
  }
  if (!tools || typeof tools.register !== 'function') return;

  // In-memory token cache: a plan is the authority; tokens are single-use and
  // expire. This is a derived cache, not a source of truth (the session log is).
  const plans = new Map();
  const TOKEN_TTL_MS = 10 * 60 * 1000;

  const prune = () => {
    const now = Date.now();
    for (const [token, plan] of plans) {
      if (now > plan.expiresAt || plan.used) plans.delete(token);
    }
  };

  const disposers = [];
  const register = (definition) => disposers.push(tools.register(definition));

  register({
    name: 'disk_scan',
    description:
      '只读扫描磁盘：返回各盘总容量/空闲空间，以及白名单内可安全清理项的体积（从大到小）。不删除任何文件。需要清理 C 盘时先调用它。',
    parameters: {
      type: 'object',
      properties: {
        drive: {
          type: 'string',
          description: '只关注某个盘符，如 "C"；省略则扫描全部。',
        },
      },
      additionalProperties: false,
    },
    output: TEXT_OUTPUT,
    execute: async (args, exec) => {
      const drive = typeof args?.drive === 'string' ? args.drive.toUpperCase().replace(':', '') : '';
      const scan = await scanAll(exec.signal);
      const drives = drive ? scan.drives.filter((d) => d.drive.toLowerCase() === `${drive.toLowerCase()}:`) : scan.drives;
      const lines = [
        '磁盘空闲概况：',
        ...drives.map((d) => `- ${d.drive} 空闲 ${d.freeGB} GB / ${d.totalGB} GB (${d.freePct}%)`),
        '',
        `可安全清理项合计约 ${scan.totalCleanableGB} GB：`,
        ...scan.targets
          .filter((t) => !t.missing && (t.bytes || 0) >= 1024 * 1024)
          .map((t) => `- ${t.id.padEnd(26)} ${String(t.sizeGB).padStart(7)} GB  ${t.path}`),
      ];
      return textResult(
        lines.join('\n') +
          `\n\n下一步：用 disk_plan 生成方案（可传 targetIds 或 desiredFreeGB）。共 ${scan.targets.filter((t) => !t.missing).length} 项有内容。`
      );
    },
  });

  register({
    name: 'disk_plan',
    description:
      '生成清理方案并返回 confirmToken（不会删除任何文件）。两种方式：传 targetIds 指定清理项；或传 desiredFreeGB + drive，让插件按"达到目标空闲空间"的最小集合自动挑选。方案必须经用户确认后，凭 confirmToken 调用 disk_apply。',
    parameters: {
      type: 'object',
      properties: {
        targetIds: {
          type: 'array',
          items: { type: 'string' },
          description: '要清理的目标 id 列表（来自 disk_scan）。与 desiredFreeGB 二选一。',
        },
        desiredFreeGB: {
          type: 'number',
          description: '目标空闲空间（GB），例如 40。插件按缺口从小到大补齐所需清理项。',
        },
        drive: {
          type: 'string',
          description: '与 desiredFreeGB 搭配，指定盘符，默认 C。',
        },
      },
      additionalProperties: false,
    },
    output: TEXT_OUTPUT,
    execute: async (args, exec) => {
      const scan = await scanAll(exec.signal);
      const input = args || {};
      const ids = Array.isArray(input.targetIds) ? input.targetIds.filter((v) => typeof v === 'string') : [];
      const validIds = new Set(TARGETS.map((t) => t.id));

      let chosen;
      let reason;
      if (ids.length > 0) {
        const unknown = ids.filter((id) => !validIds.has(id));
        if (unknown.length > 0) throw new Error(`未知的清理目标 id: ${unknown.join(', ')}。请用 disk_scan 查看可用 id。`);
        chosen = [...new Set(ids)];
        reason = '按用户指定的清理项生成方案';
      } else if (typeof input.desiredFreeGB === 'number' && input.desiredFreeGB > 0) {
        const driveLetter = typeof input.drive === 'string' ? input.drive.toUpperCase().replace(':', '') : 'C';
        const target = scan.drives.find((d) => d.drive.toLowerCase() === `${driveLetter.toLowerCase()}:`);
        if (!target) throw new Error(`找不到盘符 ${driveLetter}: 的空闲数据`);
        const gap = Math.max(0, input.desiredFreeGB - target.freeGB);
        if (gap <= 0) {
          return textResult(
            `${target.drive} 当前空闲 ${target.freeGB} GB，已达到目标 ${input.desiredFreeGB} GB，无需清理。`
          );
        }
        const candidates = scan.targets
          .filter((t) => !t.missing && (t.bytes || 0) >= 1024 * 1024 && validIds.has(t.id))
          .sort((a, b) => (b.bytes || 0) - (a.bytes || 0));
        chosen = [];
        let planned = 0;
        for (const t of candidates) {
          if (planned >= gap) break;
          chosen.push(t.id);
          planned += t.bytes / 1024 ** 3;
        }
        reason = `${target.drive} 当前空闲 ${target.freeGB} GB，距目标 ${input.desiredFreeGB} GB 差 ${Math.round(gap * 100) / 100} GB，按从大到小选取最小集合（预计 ${Math.round(planned * 100) / 100} GB）`;
      } else {
        throw new Error('请提供 targetIds 或 desiredFreeGB 之一。');
      }

      if (chosen.length === 0) throw new Error('没有可清理的项目，无法生成方案。');
      prune();
      const token = randomUUID();
      plans.set(token, {
        ids: chosen.slice().sort(),
        createdAt: Date.now(),
        expiresAt: Date.now() + TOKEN_TTL_MS,
        used: false,
      });

      const picked = scan.targets.filter((t) => chosen.includes(t.id));
      const total = toGB(picked.reduce((s, t) => s + (t.bytes || 0), 0));
      const lines = [
        reason,
        '',
        `方案包含 ${chosen.length} 项，预计释放约 ${total} GB：`,
        ...picked.map((t) => `- ${t.id} (${t.sizeGB} GB) ${t.path}`),
        '',
        `confirmToken: ${token}`,
        '令牌 10 分钟内有效、仅限本方案、只能使用一次。',
        '请先向用户展示此方案并取得同意，再调用 disk_apply 传入 confirmToken 与 confirm:true。',
      ];
      return textResult(lines.join('\n'));
    },
  });

  register({
    name: 'disk_apply',
    description:
      '执行清理方案。必须提供 disk_plan 返回的 confirmToken，并且 confirm 必须为 true；否则拒绝执行。令牌含方案确定的清理项，不可扩大范围，且只能使用一次。',
    parameters: {
      type: 'object',
      properties: {
        confirmToken: {
          type: 'string',
          description: 'disk_plan 返回的确认令牌。',
        },
        confirm: {
          type: 'boolean',
          description: '用户已明确同意该方案时为 true；缺失或 false 时仅返回提示，不删除任何文件。',
        },
      },
      required: ['confirmToken', 'confirm'],
      additionalProperties: false,
    },
    output: TEXT_OUTPUT,
    execute: async (args, exec) => {
      const token = typeof args?.confirmToken === 'string' ? args.confirmToken.trim() : '';
      if (!token) throw new Error('缺少 confirmToken：请先调用 disk_plan 生成方案。');
      prune();
      const plan = plans.get(token);
      if (!plan) throw new Error('confirmToken 无效、已过期或已使用，请重新调用 disk_plan。');
      if (args?.confirm !== true) {
        return textResult(
          '未执行。检测到 confirm 不为 true：请先把方案展示给用户，取得明确同意后，带 confirm:true 再调用。'
        );
      }

      plan.used = true;
      plans.delete(token);
      const result = await applyTargets(plan.ids, exec.signal);
      const lines = [
        `清理完成，估算释放 ${result.freedGB} GB。`,
        '',
        ...result.results.flatMap((r) => {
          const row = `- ${r.id}: ${r.removedGB} GB (${r.removedEntries} 项)`;
          return r.errors?.length ? [row, ...r.errors.map((e) => `    ! ${e}`)] : [row];
        }),
        '',
        '清理后磁盘：',
        ...result.drivesAfter.map((d) => `- ${d.drive} 空闲 ${d.freeGB} GB / ${d.totalGB} GB (${d.freePct}%)`),
      ];
      return textResult(lines.join('\n'));
    },
  });

  // Let the agent know the tools exist and how to use them safely.
  try {
    const section = ctx.get?.('systemPrompt')?.section?.({
      name: 'plugin:dsh-disk-clean',
      order: 63,
      text: GUIDANCE,
    });
    if (typeof section === 'function') ctx.effect(() => section, 'dsh-disk-clean: guidance');
  } catch {
    // systemPrompt is optional; tools still work.
  }

  return () => {
    for (const dispose of disposers.splice(0)) {
      try {
        dispose();
      } catch {
        // ignore
      }
    }
    plans.clear();
  };
}
