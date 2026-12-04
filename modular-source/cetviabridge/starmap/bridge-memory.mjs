import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createBridgeStarmapCatalog } from './bridge-catalog.mjs';

export function openBridgeStarmap(file) {
  if (!path.isAbsolute(file) || /^[\\/]{2}/.test(file) || path.basename(file) !== 'starmap.db' ||
      path.basename(path.dirname(file)) !== 'memory') throw Error('BRIDGE_STARMAP_PATH_INVALID');
  let database, catalog, identity;

  function close() {
    database?.close();
    database = catalog = identity = undefined;
  }
  function read() {
    const stat = lstatSync(file, { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || path.relative(file, realpathSync.native(file))) {
      close();
      throw Error('BRIDGE_STARMAP_PATH_INVALID');
    }
    for (const suffix of ['-wal', '-shm', '-journal']) {
      const sidecar = file + suffix;
      try {
        const info = lstatSync(sidecar);
        if (!info.isFile() || info.nlink !== 1 || path.relative(sidecar, realpathSync.native(sidecar))) {
          throw Error('BRIDGE_STARMAP_PATH_INVALID');
        }
      } catch (error) {
        if (error.code !== 'ENOENT') { close(); throw error; }
      }
    }
    const current = stat.dev + ':' + stat.ino + ':' + stat.birthtimeNs;
    if (catalog && identity === current) return catalog;
    close();
    database = new DatabaseSync(file, { readOnly: true, allowExtension: false });
    try {
      database.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=500');
      catalog = createBridgeStarmapCatalog(database);
      identity = current;
      return catalog;
    } catch (error) {
      close();
      throw error;
    }
  }

  read();
  return { read, close };
}
