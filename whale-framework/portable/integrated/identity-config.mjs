import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { findCompactSnapshot, selectIdentity } from './identity.mjs';
import { readSettings, writeSettings } from './settings.mjs';

const local = path.normalize(fileURLToPath(new URL('../../local', import.meta.url)));
const input = createInterface({ input: process.stdin, output: process.stdout });
try {
  console.log('请先退出 Cetvia。此操作只改变 Cetvia 的下次启动设置。');
  const selected = (await input.question('输入 D 盘身份目录，输入 CLEAR 恢复空白实例：')).trim().replace(/^"|"$/g, '');
  if (!selected) throw new Error('Missing path');
  const d = await readSettings(local);
  if (selected.toUpperCase() === 'CLEAR') {
    await writeSettings(local, { ...d, identity: null });
    console.log('以后按空白实例启动。');
  } else {
    const selectedSnapshot = (await input.question('离线记忆快照文件夹（可选，按回车使用身份目录内的 snapshot 或跳过）：')).trim().replace(/^"|"$/g, '');
    console.log('Cetvia 只能读取所选人格和记忆资料。与 DeepSeek 聊天时，相关背景会随消息发给 DeepSeek。对话和登录状态单独保存。');
    if ((await input.question('确认后输入 YES 并按回车：')).trim() !== 'YES') {
      console.log('已取消。');
    } else {
      const bridgeRoot = /^d:[\\/]/i.test(selected) ? path.resolve(selected) : selected;
      const snapshotRoot = selectedSnapshot
        ? (/^d:[\\/]/i.test(selectedSnapshot) ? path.resolve(selectedSnapshot) : selectedSnapshot)
        : await findCompactSnapshot(bridgeRoot);
      const identity = { mode: 'read-only', bridgeRoot, ...(snapshotRoot ? { snapshotRoot } : {}) };
      const { identity: reader } = selectIdentity(local, identity);
      try { await reader.read(snapshotRoot ? '连接检查' : ''); }
      finally { await reader.close(); }
      await writeSettings(local, { ...d, identity });
      console.log('已保存。下次启动 Cetvia 后加载你选择的伙伴资料。');
    }
  }
} catch (error) {
  console.error(error?.code === 'IDENTITY_LOCAL_OVERLAP'
    ? '未能保存。身份或快照目录不能与 Cetvia 的 local 数据目录重叠。'
    : '未能保存。请检查安装盘、目录路径以及人格或记忆文件是否齐全。');
  process.exitCode = 1;
} finally { input.close(); }
