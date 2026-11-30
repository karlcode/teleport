import { parse } from 'acorn';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { compareDrm, DRM_SCRIPT, EME_READ, EME_SCRIPT, parseDrm, parseRecord, psshSystems } from '../src/eme.js';
import { formatDrm, formatDrmProbe } from '../src/format.js';
import { paint } from '../src/tui.js';
import { width } from '../src/text.js';

const plain = paint('none');

// A browser's EME and MSE, small enough to read: each key system grants the codecs and robustness
// levels it is given, says a scheme back only when it knows the field, and gives keys when a session
// is updated. It runs inside the VM, as a device's page does, so the scripts see its own globals.
const FAKE = `
var DEVICE=__device;
function Ev(type,o){this.type=type;for(var k in o)this[k]=o[k]}
function Target(){this.__l={}}
Target.prototype.addEventListener=function(t,f){(this.__l[t]=this.__l[t]||[]).push(f)};
Target.prototype.dispatch=function(e){var l=this.__l[e.type]||[];for(var i=0;i<l.length;i++)l[i](e)};
var CODEC={'avc1':'avc','hvc1':'hevc','vp09':'vp9','av01':'av1','mp4a':'aac','ec-3':'ec-3','ac-3':'ac-3','opus':'opus'};
function codec(t){var m=/codecs="?([^",.]+)/.exec(t||'');return m?CODEC[m[1]]:null}
function Navigator(){}
function MediaKeySystemAccess(ks,c){this.keySystem=ks;this.__c=c}
MediaKeySystemAccess.prototype.getConfiguration=function(){return this.__c};
MediaKeySystemAccess.prototype.createMediaKeys=function(){var ks=this.keySystem;return Promise.resolve(new MediaKeys(ks))};
function MediaKeys(ks){this.__ks=ks}
MediaKeys.prototype.createSession=function(type){return new MediaKeySession(type)};
MediaKeys.prototype.setServerCertificate=function(){return Promise.resolve(true)};
MediaKeys.prototype.getStatusForPolicy=function(p){var s=DEVICE.systems[this.__ks];return Promise.resolve(parseFloat(p.minHdcpVersion)<=parseFloat(s.hdcp||'0')?'usable':'output-restricted')};
function MediaKeySession(type){Target.call(this);this.keyStatuses={forEach:function(){}};this.closed=new Promise(function(){})}
MediaKeySession.prototype=Object.create(Target.prototype);
MediaKeySession.prototype.generateRequest=function(t,d){var me=this;setTimeout(function(){me.dispatch(new Ev('message',{messageType:'license-request',message:new Uint8Array(40).buffer}))},1);return Promise.resolve()};
MediaKeySession.prototype.update=function(){var me=this;setTimeout(function(){me.keyStatuses={forEach:function(f){f(DEVICE.status||'usable',new Uint8Array([1,2,3,4]).buffer)}};me.dispatch(new Ev('keystatuseschange',{}))},1);return Promise.resolve()};
MediaKeySession.prototype.load=function(){return Promise.resolve(false)};
Navigator.prototype.requestMediaKeySystemAccess=function(ks,cs){DEVICE.calls=(DEVICE.calls||0)+1;var s=DEVICE.systems[ks],c=cs[0];
if(!s)return Promise.reject(new Ev('x',{name:'NotSupportedError',message:'Unsupported keySystem'}));
function take(list,kind){var o=[];for(var i=0;list&&i<list.length;i++){var k=codec(list[i].contentType),r=list[i].robustness||'',lv=s[kind][k];
if(!lv||lv.indexOf(r)<0)continue;if(list[i].encryptionScheme&&s.schemes&&s.schemes.indexOf(list[i].encryptionScheme)<0)continue;
var g={contentType:list[i].contentType,robustness:r};if(s.schemes&&list[i].encryptionScheme)g.encryptionScheme=list[i].encryptionScheme;o.push(g)}return o}
var v=take(c.videoCapabilities,'video'),a=take(c.audioCapabilities,'audio');
if((c.videoCapabilities&&c.videoCapabilities.length&&!v.length)||(c.audioCapabilities&&c.audioCapabilities.length&&!a.length))return Promise.reject(new Ev('x',{name:'NotSupportedError',message:'no capability'}));
if(c.persistentState==='required'&&!s.persistent)return Promise.reject(new Ev('x',{name:'NotSupportedError',message:'persistent'}));
if(c.distinctiveIdentifier==='required'&&!s.distinctive)return Promise.reject(new Ev('x',{name:'NotSupportedError',message:'identifier'}));
var idt=(c.initDataTypes||[]).filter(function(t){return ['cenc','keyids','webm'].indexOf(t)>=0});
return Promise.resolve(new MediaKeySystemAccess(ks,{initDataTypes:idt,videoCapabilities:v,audioCapabilities:a,persistentState:c.persistentState||'optional',distinctiveIdentifier:c.distinctiveIdentifier||'optional',sessionTypes:c.sessionTypes||['temporary']}))};
function HTMLMediaElement(){Target.call(this)}
HTMLMediaElement.prototype=Object.create(Target.prototype);
HTMLMediaElement.prototype.setMediaKeys=function(){return Promise.resolve()};
HTMLMediaElement.prototype.canPlayType=function(){return 'maybe'};
function SourceBuffer(){}
SourceBuffer.prototype.appendBuffer=function(d){DEVICE.appended=(DEVICE.appended||0)+1};
function MediaSource(){}
MediaSource.prototype.addSourceBuffer=function(){return new SourceBuffer()};
var navigator=new Navigator(),window=this,location={href:'http://tv.test/watch'},performance={now:function(){return Date.now()}};
var document=new Target();document.createElement=function(){return new HTMLMediaElement()};
`;

const sandbox = (device: unknown) => ({ __device: device, setTimeout, clearTimeout, btoa: (s: string) => Buffer.from(s, 'latin1').toString('base64'), console });

/** A device with Widevine at software levels (no HDCP above 1.4, cenc only) and ClearKey. */
const DEVICE = {
  systems: {
    'com.widevine.alpha': {
      video: { avc: ['', 'SW_SECURE_DECODE', 'SW_SECURE_CRYPTO'], hevc: ['', 'SW_SECURE_CRYPTO'] },
      audio: { aac: ['', 'SW_SECURE_CRYPTO'] },
      schemes: ['cenc'],
      persistent: true,
      distinctive: false,
      hdcp: '1.4',
    },
    'org.w3.clearkey': { video: { avc: [''], vp9: [''] }, audio: { aac: [''], opus: [''] }, schemes: null, persistent: false, distinctive: false },
  },
};

const pssh = (systemHex: string) => {
  const b = Buffer.alloc(32);
  b.writeUInt32BE(32, 0);
  b.write('pssh', 4, 'latin1');
  Buffer.from(systemHex, 'hex').copy(b, 12);
  return b;
};
const WIDEVINE_PSSH = pssh('edef8ba979d64acea3c827dcd51d21ed');

/** An app, as a player library would do it: one refused try, then a grant, keys, a session, and a cbcs init segment. */
const APP = `
var V='video/mp4; codecs="avc1.4d401f"',A='audio/mp4; codecs="mp4a.40.2"',video=new HTMLMediaElement(),out={};
out.same=navigator.requestMediaKeySystemAccess('com.widevine.alpha',[{initDataTypes:['cenc'],videoCapabilities:[{contentType:V,robustness:'HW_SECURE_ALL'}]}]);
var init=new Uint8Array(64);var schm=[0,0,0,20,115,99,104,109,0,0,0,0,99,98,99,115,0,1,0,0];for(var i=0;i<schm.length;i++)init[20+i]=schm[i];
var done=out.same.then(null,function(){return navigator.requestMediaKeySystemAccess('com.widevine.alpha',[{initDataTypes:['cenc'],
  videoCapabilities:[{contentType:V,robustness:'SW_SECURE_CRYPTO',encryptionScheme:'cenc'}],audioCapabilities:[{contentType:A,robustness:'SW_SECURE_CRYPTO'}]}])})
.then(function(acc){return acc.createMediaKeys()}).then(function(mk){video.setMediaKeys(mk);var s=mk.createSession();
var ms=new MediaSource(),sb=ms.addSourceBuffer(V);sb.appendBuffer(init);sb.appendBuffer(new Uint8Array(100000));
return s.generateRequest('cenc',new Uint8Array(__pssh)).then(function(){return s.update(new Uint8Array(10))})}).then(function(){return new Promise(function(r){setTimeout(r,20)})});
`;

describe('the DRM matrix', () => {
  it('is ES5', () => {
    expect(() => parse(DRM_SCRIPT, { ecmaVersion: 5 })).not.toThrow();
  });

  it('asks each key system for robustness per codec, video and audio apart, and the rest', async () => {
    const device = structuredClone(DEVICE) as typeof DEVICE & { calls?: number };
    const ctx = sandbox(device);
    const raw = await runInNewContext(FAKE + DRM_SCRIPT, ctx);
    const r = parseDrm(JSON.parse(JSON.stringify(raw)));
    expect(r.eme).toBe(true);
    expect(r.systems.map((s) => s.ks)).toEqual(['com.widevine.alpha', 'org.w3.clearkey']);
    const wv = r.systems[0]!;
    expect(wv.video.avc).toEqual(['', 'SW_SECURE_DECODE', 'SW_SECURE_CRYPTO']);
    expect(wv.video.hevc).toEqual(['', 'SW_SECURE_CRYPTO']);
    expect(wv.video.vp9).toBeUndefined();
    expect(wv.audio.aac).toEqual(['', 'SW_SECURE_CRYPTO']);
    expect(wv.schemes).toEqual({ cenc: 'yes', cbcs: 'no' });
    expect(wv).toMatchObject({ persistent: true, distinctive: false, initDataTypes: ['cenc', 'keyids', 'webm'] });
    expect(wv.hdcp).toMatchObject({ '1.4': 'usable', '2.2': 'output-restricted' });
    // An engine that doesn't know encryptionScheme grants it without saying it back: "ignored", never yes.
    expect(r.systems[1]!.schemes).toEqual({ cenc: 'ignored', cbcs: 'ignored' });
    expect(r.absent).toContain('com.microsoft.playready.recommendation');
    // Few requests: one for each key system that isn't there, and the matrix for those that are.
    expect(r.asked).toBe(device.calls);
    expect(r.asked).toBeLessThan(40);
    const lines = formatDrmProbe(r, plain, 100).join('\n');
    if (process.env.SHOW) console.log(lines);
    expect(lines).toMatch(/widevine/);
    expect(lines).toMatch(/SW_DEC/);
    expect(lines).toMatch(/cbcs ignored/);
  });

  it('says so when there is no EME, and reads prefixed EME where there is', async () => {
    const raw = await runInNewContext(`var navigator={},window=this,performance={now:function(){return 1}};var document={createElement:function(){return {webkitGenerateKeyRequest:function(){},canPlayType:function(t,ks){return ks==='org.w3.clearkey'&&/avc1/.test(t)?'maybe':''}}}};${DRM_SCRIPT}`, sandbox({}));
    const r = parseDrm(JSON.parse(JSON.stringify(raw)));
    expect(r.eme).toBe(false);
    expect(r.prefixed?.['org.w3.clearkey']).toMatchObject({ avc: 'maybe', hevc: 'no' });
    expect(r.notes.join(' ')).toMatch(/prefixed/);
  });
});

describe('the EME recorder', () => {
  it('is ES5', () => {
    expect(() => parse(EME_SCRIPT, { ecmaVersion: 5 })).not.toThrow();
  });

  it('records what the app asked and got, and the app gets exactly what the engine gave', async () => {
    const device = structuredClone(DEVICE);
    const ctx = { ...sandbox(device), __pssh: [...WIDEVINE_PSSH] };
    await runInNewContext(`${FAKE}${EME_SCRIPT}${APP}done`, ctx);
    // The promise the app holds is the engine's own, not a copy.
    expect(runInNewContext('out.same instanceof Promise', ctx)).toBe(true);
    const record = parseRecord(runInNewContext(EME_READ, ctx));
    expect(record).not.toBeNull();
    const kinds = record!.events.map((e) => e.k);
    expect(kinds).toEqual(expect.arrayContaining(['access', 'mediakeys', 'attach', 'session', 'source', 'scheme', 'request', 'message', 'update', 'keys']));
    const [refused, granted] = record!.events.filter((e) => e.k === 'access');
    expect(refused!.err).toMatch(/NotSupportedError/);
    expect(granted!.asked![0]!.video[0]).toMatchObject({ rob: 'SW_SECURE_CRYPTO', scheme: 'cenc' });
    expect(granted!.got!.video[0]).toMatchObject({ rob: 'SW_SECURE_CRYPTO', scheme: 'cenc' });
    expect(record!.events.find((e) => e.k === 'scheme')!.scheme).toBe('cbcs');
    expect(record!.events.find((e) => e.k === 'keys')!.keys).toEqual([['01020304', 'usable']]);
    // The big append was not scanned past its first 4 KB, and both reached the engine.
    expect(device).toMatchObject({ appended: 2 });

    // Compared with the matrix the probe read on the same device.
    const matrix = parseDrm(JSON.parse(JSON.stringify(await runInNewContext(FAKE + DRM_SCRIPT, sandbox(structuredClone(DEVICE))))));
    const a = compareDrm(record, matrix, true, 'now');
    expect(a.keySystem).toBe('com.widevine.alpha');
    expect(a.rows.find((r) => r.what === 'video avc')).toMatchObject({ capable: 'SW_SECURE_DECODE', asked: 'SW_SECURE_CRYPTO', got: 'SW_SECURE_CRYPTO', flag: 'gap' });
    expect(a.gaps.join('\n')).toMatch(/asks SW_SECURE_CRYPTO for video avc and gets SW_SECURE_CRYPTO; the device grants up to SW_SECURE_DECODE/);
    expect(a.gaps.join('\n')).toMatch(/asks only cenc; the stream is cbcs/);
    expect(a.gaps.join('\n')).toMatch(/1 request refused before widevine was granted \(at HW_SECURE_ALL\)/);
    expect(a.pssh).toEqual(['widevine']);
    expect(a.timeline.map((t) => t.what)).toEqual(['first request', 'granted', 'MediaKeys', 'attached', 'session', 'licence request', 'licence in', 'key usable']);
    // Every width a terminal is resized to: nothing past the edge, and nothing cut off at its end.
    for (let cols = 30; cols <= 140; cols += 5)
      for (const l of [...formatDrm(a, plain, cols), ...formatDrmProbe(matrix, plain, cols)]) {
        expect(width(l), `${cols}: ${l}`).toBeLessThanOrEqual(cols - 1);
        expect(l, `${cols}`).not.toMatch(/…$/);
      }
    const lines = formatDrm(a, plain, 110).join('\n');
    if (process.env.SHOW) console.log(lines);
    expect(lines).toMatch(/granted widevine/);
    expect(lines).toMatch(/device can/);
  });

  it('leaves an engine without EME alone, and never throws into the app', () => {
    const r = runInNewContext(`var window=this,location={href:'x'},document={addEventListener:function(){throw new Error('no')}};${EME_SCRIPT}JSON.stringify(window.__teleportEme)`, {});
    expect(JSON.parse(r)).toMatchObject({ ev: [], drop: 0 });
    // A native method that throws still throws the engine's own error, unchanged.
    const err = runInNewContext(`${FAKE}Navigator.prototype.requestMediaKeySystemAccess=function(){throw new TypeError('bad args')};${EME_SCRIPT}
      try{navigator.requestMediaKeySystemAccess()}catch(e){e.message}`, sandbox(DEVICE));
    expect(err).toBe('bad args');
  });

  it('reads the DRM systems from init data', () => {
    expect(psshSystems(Buffer.concat([WIDEVINE_PSSH, pssh('9a04f07998404286ab92e65be0885f95')]).toString('base64'))).toEqual(['widevine', 'playready']);
    expect(psshSystems('AAAA')).toEqual([]);
  });

  it('refuses what a page wrote that is not a record', () => {
    expect(parseRecord('nope')).toBeNull();
    expect(parseRecord(JSON.stringify({ ev: [{ k: 'evil', t: 1 }, { k: 'access', t: 'x', asked: 'no' }] }))!.events).toEqual([{ k: 'access', t: 0 }]);
  });
});
