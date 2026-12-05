// Produce an overlay from the actual installed bridge, retaining its local adaptations.
// Usage: node Prepare-ConsoleReceipts.mjs <bridge-root> <empty-stage-root>
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const [input, stage] = process.argv.slice(2);
assert.ok(path.isAbsolute(input) && path.isAbsolute(stage));
const source = path.join(input,'src','bridge.js');
const here = path.dirname(fileURLToPath(import.meta.url));
const before = fs.readFileSync(source,'utf8');
const newline = before.includes('\r\n') ? '\r\n' : '\n';
let text = before.replaceAll('\r\n','\n');
const marker = '// CETVIA_VERIFIED_RECEIPTS_V1';
function replace(old, updated) {
  const pos = text.indexOf(old);
  assert.ok(pos !== -1 && text.indexOf(old,pos + old.length) === -1,'Unexpected bridge layout at '+old.slice(0,68));
  text = text.slice(0,pos) + updated + text.slice(pos+old.length);
}
if (!text.includes(marker)) {
  replace("import { fileURLToPath } from 'node:url';",[
    marker, "import consoleReceiptHelpers from './console-receipts.cjs';",
    "import receiptCodec from './tool-receipts.cjs';", "import { fileURLToPath } from 'node:url';"
  ].join('\n'));
  replace('  const consoleRequestBySession = new Map();','  const verifiedConsoleTurns = consoleReceiptHelpers.createConsoleReceipts(receiptCodec);\n  const consoleRequestBySession = new Map();');
  const prompt = "                const accepted = await api.sessions.prompt({ sessionId, mode: 'queue', requestId: rid, content: parts });";
  replace(prompt,'                verifiedConsoleTurns.submit(sessionId, String(targetKey), rid);\n'+prompt);
  replace('                result = { ok: true, accepted };\n              } catch (e) {\n                cetviaRequestByKey.delete(String(targetKey));',
    '                result = { ok: true, accepted, consoleRid:rid };\n              } catch (e) {\n                verifiedConsoleTurns.reject(rid);\n                if (cetviaRequestByKey.get(String(targetKey)) === rid) cetviaRequestByKey.delete(String(targetKey));');
  replace('                ? (cetviaRequestByKey.get(String(targetKey)) || null)','                ? result.consoleRid');
  replace("            if (!isCurrentSession(key, frame.sessionId)) continue;\n            // 只有",
    "            if (!isCurrentSession(key, frame.sessionId)) continue;\n            const certifiedReply = verifiedConsoleTurns.observe(frame.sessionId, String(key), frame.event);\n            if (certifiedReply?.panelIds.length && certifiedReply.toolReceipts.length) {\n              try { fs.appendFileSync(CONSOLE_HTTP_LOG, JSON.stringify({ type:'cetvia/panel-receipts', ...certifiedReply }) + '\\n', 'utf8'); } catch { /* The original message remains readable. */ }\n            }\n            // 只有");
  for (const [prefix, rid] of [['                     ','rid'],['                    ','__rid2']]) {
    const row = "appendConsoleChatRole('assistant', plain, { requestId: "+rid+", source: { rpcId: "+rid+", channel: 'console' } });";
    replace(row,[
      "const replyId = certifiedReply?.requestId ?? "+rid+";",
      "appendConsoleChatRole('assistant', plain, { key:String(key), requestId:replyId, source:{rpcId:replyId,channel:'console'},",
      "  toolReceipts:certifiedReply?.toolReceipts });"
    ].join('\n'+prefix));
  }
  replace("          appendConsoleChatRole('assistant', text, { requestId: rid, source: { rpcId: rid, channel: 'console' } });",
    "          const panelDeliveryId = verifiedConsoleTurns.sent(key);\n          appendConsoleChatRole('assistant', text, { key, panelDeliveryId, requestId: rid, source: { rpcId: rid, channel: 'console' } });");
  replace("sendJson({ ok: true, key, delivered: true, requestId: rid });","sendJson({ ok: true, key, delivered: true, requestId: rid, panelDeliveryId });");
  replace('        if (extra.requestId) row.requestId = extra.requestId;',
    "        if (extra.panelDeliveryId) row.panelDeliveryId = extra.panelDeliveryId;\n        if (extra.toolReceipts?.length) row.toolReceipts = extra.toolReceipts;\n        if (extra.requestId) row.requestId = extra.requestId;");
  replace("              const out = [];\n              for (const line of lines) {\n                if (!line) continue;\n                let row = null;",
    "              const out = [], annotations = new Map();\n              for (const line of lines) {\n                if (!line) continue;\n                let row = null;");
  replace("                if (!row || !row.role || typeof row.text !== 'string') continue;\n                if (since",
    "                if (row?.type === 'cetvia/panel-receipts' && Array.isArray(row.panelIds) && Array.isArray(row.toolReceipts)) {\n                  for (const id of row.panelIds) annotations.set(id,row);\n                  continue;\n                }\n                if (!row || !row.role || typeof row.text !== 'string') continue;\n                if (since");
  replace("              return out;\n            } catch { return []; }\n          };\n          let file = CONSOLE_HTTP_LOG;",
    "              for (const row of out) {\n                const cert = annotations.get(row.panelDeliveryId);\n                if (cert && row.role === 'assistant' && row.key === cert.key && row.source?.channel === 'console') {\n                  row.requestId = cert.requestId; row.source.rpcId = cert.requestId; row.toolReceipts = cert.toolReceipts;\n                }\n              }\n              return out;\n            } catch { return []; }\n          };\n          let file = CONSOLE_HTTP_LOG;");
  replace('        collectors.clear(); // 清除旧 turn collector','        verifiedConsoleTurns.reset();\n        collectors.clear(); // 清除旧 turn collector');
}
assert.ok(!fs.existsSync(stage) || fs.readdirSync(stage).length === 0,'Use an empty stage');
const out = path.join(stage,'src');
fs.mkdirSync(out,{recursive:true});
fs.writeFileSync(path.join(out,'bridge.js'),text.replaceAll('\n',newline),{flag:'wx'});
fs.copyFileSync(path.join(here,'console-receipts.cjs'),path.join(out,'console-receipts.cjs'),fs.constants.COPYFILE_EXCL);
fs.copyFileSync(path.join(here,'../whale-framework/portable/chat/tool-receipts.cjs'),path.join(out,'tool-receipts.cjs'),fs.constants.COPYFILE_EXCL);
const digest = value => createHash('sha256').update(value).digest('hex');
fs.writeFileSync(path.join(stage,'receipt-plan.json'), JSON.stringify(fs.readdirSync(out).map(name=>({
  file:'src/'+name, before:fs.existsSync(path.join(input,'src',name))?digest(fs.readFileSync(path.join(input,'src',name))):null,after:digest(fs.readFileSync(path.join(out,name)))})),null,2));
console.log('Prepared bridge receipt overlay.');

