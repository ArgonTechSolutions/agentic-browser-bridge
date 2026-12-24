import {lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {isAbsolute, join} from 'node:path';

export function stateDir() {
  const dir = process.env.ABB_CONNECTED_DIR;
  if (!dir || !isAbsolute(dir)) throw Error('Set ABB_CONNECTED_DIR to a private absolute directory.');
  mkdirSync(dir, {recursive:true, mode:0o700});
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o077)
    throw Error('Use an owned private directory (0700).');
  return dir;
}

export function load(file, fallback) {
  try { return JSON.parse(readFileSync(join(stateDir(), file), 'utf8')); }
  catch (err) {
    if (err.code === 'ENOENT' && fallback !== undefined) return fallback;
    throw err;
  }
}

export function save(file, value) {
  const target = join(stateDir(), file);
  const temp = target + '.' + randomUUID();
  writeFileSync(temp, JSON.stringify(value), {mode:0o600, flag:'wx'});
  renameSync(temp, target);
}
