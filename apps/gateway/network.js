import http from 'node:http';
import https from 'node:https';
import {readFileSync} from 'node:fs';
import {isIP} from 'node:net';
import {isAbsolute} from 'node:path';

export function endpoint(address) {
  if (typeof address !== 'string' || !/^wss:\/\/[^/?#@\s\\]+\/device$/.test(address))
    throw Error('Expected wss://HOST/device');
  return new URL(address);
}

export function network(config, override) {
  const fail = () => { throw Error('Invalid gateway.json. Check listenHost, port, publicUrl and TLS mode.'); };
  if (!config || typeof config !== 'object' || Array.isArray(config) ||
      Object.keys(config).some(k=>!['listenHost','port','publicUrl','tls','trustedProxy','viewer'].includes(k))) fail();
  const {listenHost:host='127.0.0.1',port=8787,publicUrl,tls,trustedProxy=false} = config;
  const validPort = n => Number.isInteger(n) && n>=0 && n<=65535;
  if (!isIP(host) || !validPort(port) || !validPort(override ?? port) || typeof trustedProxy !== 'boolean') fail();
  const loopback = host==='127.0.0.1' || host==='::1';
  const url = publicUrl === undefined ? undefined : endpoint(publicUrl).href;
  if (!loopback && (!url || (!trustedProxy && !tls))) fail();
  if(config.viewer!==undefined && typeof config.viewer!=='boolean')fail();
  let viewer;
  const reject = (req,res)=>viewer && req.url.startsWith('/viewer/') ? viewer(req,res) : res.writeHead(404).end();
  let server;
  if (tls !== undefined) {
    if (trustedProxy || !tls || typeof tls !== 'object' ||
        Object.keys(tls).some(k=>!['certFile','keyFile'].includes(k)) ||
        ![tls.keyFile,tls.certFile].every(f=>typeof f==='string' && isAbsolute(f))) fail();
    server = https.createServer({minVersion:'TLSv1.2',
      key:readFileSync(tls.keyFile),cert:readFileSync(tls.certFile)},reject);
  } else server = http.createServer(reject);
  return {host,port:override ?? port,url,server,loopback,setViewer(handler){viewer=handler;}};
}
