// Minimal RFC 6455 fixture for testing Node's actual WebSocket client against a
// loopback OneBot gateway. No production config, credentials or QQ is involved.
import http from 'node:http';
import { createHash } from 'node:crypto';

function frame(opcode, bytes) {
  const body = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  let header;
  if (body.length < 126) { header = Buffer.alloc(2); header[1] = body.length; }
  else if (body.length <= 65535) { header = Buffer.alloc(4); header[1] = 126; header.writeUInt16BE(body.length, 2); }
  else { header = Buffer.alloc(10); header[1] = 127; header.writeBigUInt64BE(BigInt(body.length), 2); }
  header[0] = 0x80 | opcode; return Buffer.concat([header, body]);
}

export async function oneBotGateway(t, { onAction } = {}) {
  const sockets = new Set(), actions = [], upgrades = [];
  const server = http.createServer((_req, res) => { res.writeHead(404); res.end(); });
  const send = (socket, packet) => socket.write(frame(1, JSON.stringify(packet)));
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://fixture.local');
    upgrades.push({ tokenMatched: url.searchParams.get('access_token') === 'fixture-secret' });
    if (url.searchParams.get('access_token') !== 'fixture-secret') { socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n'); return; }
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    sockets.add(socket); socket.on('error', () => {}); socket.on('close', () => sockets.delete(socket));
    let buffer = Buffer.alloc(0);
    function receive(chunk) {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 2) {
        const opcode = buffer[0] & 15, masked = Boolean(buffer[1] & 0x80);
        let length = buffer[1] & 127, offset = 2;
        if (length === 126) { if (buffer.length < 4) return; length = buffer.readUInt16BE(2); offset = 4; }
        else if (length === 127) { if (buffer.length < 10) return; const large = buffer.readBigUInt64BE(2); if (large > 1024n * 1024n) { socket.destroy(); return; } length = Number(large); offset = 10; }
        if (!masked || length > 1024 * 1024) { socket.destroy(); return; }
        if (buffer.length < offset + 4 + length) return;
        const mask = buffer.subarray(offset, offset + 4), body = Buffer.from(buffer.subarray(offset + 4, offset + 4 + length));
        buffer = buffer.subarray(offset + 4 + length);
        for (let i = 0; i < body.length; i++) body[i] ^= mask[i % 4];
        if (opcode === 8) { socket.end(frame(8, body)); return; }
        if (opcode === 9) { socket.write(frame(10, body)); continue; }
        if (opcode === 10) continue;
        if (opcode !== 1) { socket.destroy(); return; }
        let packet;
        try { packet = JSON.parse(body.toString('utf8')); } catch { socket.destroy(); return; }
        actions.push(packet);
        if (onAction?.(packet, response => send(socket, { ...response, echo: packet.echo })) === true) continue;
        const data = packet.action === 'get_login_info' ? { user_id: 9000, nickname: 'fixture' }
          : packet.action === 'get_status' ? { online: true, good: true } : { fixture: true };
        send(socket, { status: 'ok', retcode: 0, data, echo: packet.echo });
      }
    }
    socket.on('data', receive); if (head.length) receive(head);
    send(socket, { post_type: 'meta_event', meta_event_type: 'lifecycle', sub_type: 'connect', self_id: 9000, time: 1795600000 });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(async () => { for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)); });
  return {
    url: `ws://127.0.0.1:${server.address().port}/onebot`, actions, upgrades,
    broadcast: packet => { for (const socket of sockets) send(socket, packet); },
    disconnect: () => { for (const socket of sockets) socket.destroy(); }
  };
}
