let resolveLoaded;
const loaded = new Promise(resolve => { resolveLoaded = resolve; });
process.on('message', async message => {
  if (message !== 'stop') return;
  await loaded;
  process.emit('SIGTERM');
  if (process.connected) process.disconnect();
});
process.once('disconnect', async () => {
  await loaded;
  process.emit('SIGTERM');
});
try {
  await import('../framework/scripts/start-qq-read-http.mjs');
} finally {
  resolveLoaded();
}
if (process.exitCode && process.connected) process.disconnect();
