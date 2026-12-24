export const chunkSize = 128 * 1024;
export const limit = 32 * 1024 * 1024;
export function safeName(name) {
  if (typeof name !== 'string' || !/^[\p{L}\p{N}_][\p{L}\p{N} ._()-]{0,119}$/u.test(name) ||
      /[. ]$/.test(name) || Buffer.byteLength(name)>180 ||
      /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) throw Error('Invalid file name.');
  return name;
}
export function size(n) {
  if (!Number.isSafeInteger(n) || n<0 || n>limit) throw Error('Expected 0–32 MiB.');
  return n;
}
export function decode(data, length) {
  if (typeof data!=='string' || data.length>4*Math.ceil(chunkSize/3)) throw Error('Invalid block.');
  const bytes=Buffer.from(data,'base64');
  if (bytes.length!==length || bytes.toString('base64')!==data) throw Error('Incomplete block.');
  return bytes;
}
