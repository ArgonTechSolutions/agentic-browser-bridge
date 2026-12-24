import http from 'node:http';
import {join, isAbsolute} from 'node:path';
import {stateDir, load} from '../state.js';

export const shared = process.env.ABB_GATEWAY_SOCKET !== undefined;
export function socketPath() {
  if (!shared) return join(stateDir(),'gateway.sock');
  const path = process.env.ABB_GATEWAY_SOCKET;
  if (!isAbsolute(path) || Buffer.byteLength(path)>103) throw Error('Use a short absolute ABB_GATEWAY_SOCKET.');
  return path;
}

// A running stdio agent cannot switch users when someone logs in again.
let pinned;
export function credentials() {
  const session = pinned ??= load('session.json');
  if (session.socket !== socketPath() || !/^[A-Za-z0-9_-]{43}$/.test(session.credential))
    throw Error('Invalid session for this gateway.');
  return {authorization:'Bearer '+session.credential};
}

export function request(action, params = {}, signal, authenticated = true) {
  return new Promise((resolve, reject) => {
    const headers = shared && authenticated ? credentials() : {};
    const req = http.request({headers, socketPath:socketPath(), method:'POST', path:'/' + action, signal}, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        try {
          const result = JSON.parse(Buffer.concat(chunks));
          if (res.statusCode === 200) resolve(result);
          else reject(Error(result.error));
        } catch (error) { reject(error); }
      });
    });
    req.on('error', reject);
    req.end(JSON.stringify(params));
  });
}
