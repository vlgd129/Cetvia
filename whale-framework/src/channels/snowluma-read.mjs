const ACTIONS = new Set(['get_record', 'fetch_face_entity']);
const MEDIA_CACHE_KEY = /^[A-Za-z0-9_.+=@-]{1,512}$/;

export function isSnowLumaReadAction(action) {
  return ACTIONS.has(action);
}

export function isMediaCacheKey(value) {
  return typeof value === 'string' && value === value.trim() && MEDIA_CACHE_KEY.test(value) &&
    value !== '.' && !value.includes('..');
}

export function snowLumaReadParams(action, params) {
  const keys = Object.keys(params);
  if (action === 'get_record') {
    const key = keys[0];
    if (keys.length !== 1 || (key !== 'file' && key !== 'file_id')) return null;
    const value = params[key];
    return isMediaCacheKey(value) ? { [key]: value } : null;
  }
  if (action === 'fetch_face_entity') {
    if (!keys.includes('face_id') || keys.some(key => key !== 'face_id' && key !== 'refresh')) return null;
    const id = params.face_id;
    const numericId = typeof id === 'string' && /^\d+$/.test(id) ? Number(id) : id;
    if (!Number.isSafeInteger(numericId) || numericId < 0 || numericId > 2147483647) return null;
    if (!keys.includes('refresh')) return { face_id: id };
    const refresh = params.refresh;
    if (refresh !== false && refresh !== 'false') return null;
    return { face_id: id, refresh };
  }
  return null;
}
