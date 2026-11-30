// DRM, read generically, two ways. The matrix (`tlpt probe drm`) asks the engine what each key system
// grants: video and audio robustness separately, per codec, encryption schemes, persistent sessions, a
// distinctive identifier and HDCP. The recorder (`tlpt drm on`) is loaded ahead of the app's own scripts
// and writes down every call the page makes into EME: the configurations it passed to
// requestMediaKeySystemAccess and what was granted, MediaKeys, server certificates, sessions, their
// init data, licence messages and key statuses, with times; and from MSE, the types the page plays and
// the scheme its init segments say they are encrypted with. Nothing in either knows a player library:
// they sit on the browser's own API, so they read any player the same way. The laptop puts the two
// side by side (`tlpt drm`): what the device can do, what the app asked for, what it got.

const js = (v: unknown) => JSON.stringify(v);

// ---- What is asked ---------------------------------------------------------------------------------

export const VIDEO_CODECS: [string, string][] = [
  ['avc', 'video/mp4; codecs="avc1.640028"'],
  ['hevc', 'video/mp4; codecs="hvc1.1.6.L120.90"'],
  ['vp9', 'video/mp4; codecs="vp09.00.40.08"'],
  ['av1', 'video/mp4; codecs="av01.0.08M.08"'],
];
export const AUDIO_CODECS: [string, string][] = [
  ['aac', 'audio/mp4; codecs="mp4a.40.2"'],
  ['ec-3', 'audio/mp4; codecs="ec-3"'],
  ['ac-3', 'audio/mp4; codecs="ac-3"'],
  ['opus', 'audio/mp4; codecs="opus"'],
];
export const WIDEVINE_LEVELS = ['HW_SECURE_ALL', 'HW_SECURE_DECODE', 'HW_SECURE_CRYPTO', 'SW_SECURE_DECODE', 'SW_SECURE_CRYPTO'];
export const PLAYREADY_LEVELS = ['3000', '2000', '150'];
const INIT_TYPES = ['cenc', 'keyids', 'webm', 'sinf', 'skd'];
export const SCHEMES = ['cenc', 'cbcs'];
export const HDCP = ['1.0', '1.4', '2.0', '2.1', '2.2', '2.3'];

/** Each key system asked for, with the robustness levels it knows, highest first. Any not answered is asked only once. */
export const KEY_SYSTEMS: { name: string; short: string; levels: string[] }[] = [
  { name: 'com.widevine.alpha', short: 'widevine', levels: WIDEVINE_LEVELS },
  { name: 'com.microsoft.playready.recommendation', short: 'playready.recommendation', levels: PLAYREADY_LEVELS },
  { name: 'com.microsoft.playready.recommendation.3000', short: 'playready.recommendation.3000', levels: PLAYREADY_LEVELS },
  { name: 'com.microsoft.playready.hardware', short: 'playready.hardware', levels: PLAYREADY_LEVELS },
  { name: 'com.microsoft.playready.software', short: 'playready.software', levels: PLAYREADY_LEVELS },
  { name: 'com.microsoft.playready', short: 'playready', levels: PLAYREADY_LEVELS },
  { name: 'org.w3.clearkey', short: 'clearkey', levels: [] },
  { name: 'com.apple.fps', short: 'fairplay', levels: [] },
  { name: 'com.apple.fps.1_0', short: 'fairplay 1.0', levels: [] },
  { name: 'com.apple.fps.3_0', short: 'fairplay 3.0', levels: [] },
];
/** For the prefixed EME of engines before unprefixed EME (Chromium 38): canPlayType with a key system. */
/** Codecs for prefixed EME: open builds of old Chromium have no H.264, and webm was its first EME container. */
export const PREFIXED_CODECS: [string, string][] = [...VIDEO_CODECS, ['vp8', 'video/webm; codecs="vp8"']];
const PREFIXED = ['com.widevine.alpha', 'com.microsoft.playready', 'org.w3.clearkey', 'webkit-org.w3.clearkey'];

/** Per request, and in all: an old device can take seconds over a key system, or never answer. */
const ASK_MS = 6000;
const DEADLINE_MS = 45_000;
export const DRM_WAIT_MS = DEADLINE_MS + 15_000;

// ---- The matrix, on the device ---------------------------------------------------------------------

/**
 * ES5. Asks one request at a time, each against its own timeout, and answers what it has at the
 * deadline. For each key system: one request with every codec at no robustness says whether it is
 * there and which codecs and init data types it takes; then one request per robustness level, video and
 * audio apart, each with every codec it took; one per scheme, persistent licences and a distinctive
 * identifier; and HDCP through one MediaKeys, where the engine can ask a policy.
 */
export const DRM_SCRIPT = `(function(){
var W=window,N=W.navigator,P=W.performance,now=function(){return P&&P.now?P.now():new Date().getTime()},t0=now();
var VIDEO=${js(VIDEO_CODECS)},AUDIO=${js(AUDIO_CODECS)},KS=${js(KEY_SYSTEMS.map((k) => [k.name, k.levels]))},IDT=${js(INIT_TYPES)},SCH=${js(SCHEMES)},HD=${js(HDCP)},PRE=${js(PREFIXED)},PV=${js(PREFIXED_CODECS)};
var out={eme:!!N.requestMediaKeySystemAccess,secure:W.isSecureContext===undefined?null:!!W.isSecureContext,systems:[],prefixed:null,asked:0,timedOut:0,cut:false,policy:typeof W.MediaKeys!=='undefined'&&!!W.MediaKeys.prototype&&'getStatusForPolicy' in W.MediaKeys.prototype};
try{var V=document.createElement('video');if('webkitGenerateKeyRequest' in V){out.prefixed={};for(var a=0;a<PRE.length;a++){var row={};for(var b=0;b<PV.length;b++){try{row[PV[b][0]]=V.canPlayType(PV[b][1],PRE[a])||'no'}catch(e){row[PV[b][0]]=null}}out.prefixed[PRE[a]]=row}}}catch(e){}
if(!out.eme||typeof Promise!=='function')return out;
function caps(list,r,s){var o=[];for(var i=0;i<list.length;i++){var c={contentType:list[i][1],robustness:r};if(s)c.encryptionScheme=s;o.push(c)}return o}
function ask(ks,cfg,cb){if(now()-t0>${DEADLINE_MS}){out.cut=true;return cb(undefined,null)}out.asked++;var done=false,p;
var timer=setTimeout(function(){if(done)return;done=true;out.timedOut++;cb(undefined,null)},${ASK_MS});
try{p=N.requestMediaKeySystemAccess(ks,[cfg])}catch(e){done=true;clearTimeout(timer);return cb(null,null)}
p.then(function(a){if(done)return;done=true;clearTimeout(timer);var c=null;try{c=a.getConfiguration()}catch(e){}cb(a,c)},function(){if(done)return;done=true;clearTimeout(timer);cb(null,null)})}
function took(list,c,key){var o=[],got=c&&c[key]||[];for(var i=0;i<list.length;i++)for(var j=0;j<got.length;j++)if(got[j].contentType===list[i][1]){o.push(list[i]);break}return o}
function names(list){var o=[];for(var i=0;i<list.length;i++)o.push(list[i][0]);return o}
var q=[],resolve;function step(){var f=q.shift();if(f)f(step);else if(resolve)resolve(out)}
function sys(at){if(at>=KS.length)return;var name=KS[at][0],levels=KS[at][1];
var r={ks:name,present:null,idt:[],video:{},audio:{},schemes:{},persistent:null,distinctive:null,hdcp:null,ms:null},v=[],au=[],acc=null,ts=now();out.systems.push(r);
function last(){q.push(function(n){r.ms=now()-ts;sys(at+1);n()})}
q.push(function(next){ask(name,{initDataTypes:IDT,videoCapabilities:caps(VIDEO,''),audioCapabilities:caps(AUDIO,'')},function(a,c){
if(a===undefined||!a){if(a===null)r.present=false;last();return next()}r.present=true;acc=a;
r.idt=c&&c.initDataTypes?[].slice.call(c.initDataTypes):[];v=took(VIDEO,c,'videoCapabilities');au=took(AUDIO,c,'audioCapabilities');
var i;for(i=0;i<v.length;i++)r.video[v[i][0]]=[''];for(i=0;i<au.length;i++)r.audio[au[i][0]]=[''];
detail();last();next()})});
function level(kind,lv){q.push(function(next){var list=kind==='video'?v:au;if(!list.length)return next();var cfg={initDataTypes:r.idt};cfg[kind+'Capabilities']=caps(list,lv);
ask(name,cfg,function(a,c){var got=a?took(list,c,kind+'Capabilities'):[],i;for(i=0;i<got.length;i++)r[kind][got[i][0]].push(lv);if(a===undefined)for(i=0;i<list.length;i++)r[kind][list[i][0]].push('?'+lv);next()})})}
function base(s){var first=v.length?v:au,cfg={initDataTypes:r.idt};cfg[v.length?'videoCapabilities':'audioCapabilities']=caps([first[0]],'',s);return cfg}
function one(key,extra,val){q.push(function(next){if(!v.length&&!au.length)return next();var cfg=base(''),k;for(k in extra)cfg[k]=extra[k];
ask(name,cfg,function(a,c){r[key]=a===undefined?null:val(a,c);next()})})}
function scheme(s){q.push(function(next){if(!v.length&&!au.length)return next();
ask(name,base(s),function(a,c){var cs=c&&(c.videoCapabilities&&c.videoCapabilities.length?c.videoCapabilities:c.audioCapabilities);r.schemes[s]=a===undefined?null:!a?'no':cs&&cs[0]&&cs[0].encryptionScheme?'yes':'ignored';next()})})}
function hdcp(){q.push(function(next){var done=false,t=setTimeout(fin,${ASK_MS});
function fin(){if(done)return;done=true;clearTimeout(t);next()}
try{acc.createMediaKeys().then(function(mk){r.hdcp={};var i=0;function nx(){if(done)return;if(i>=HD.length)return fin();var hv=HD[i++];
try{mk.getStatusForPolicy({minHdcpVersion:hv}).then(function(st){r.hdcp[hv]=String(st);nx()},function(){r.hdcp[hv]='rejected';nx()})}catch(e){r.hdcp[hv]='threw';nx()}}nx()},fin)}catch(e){fin()}})}
function detail(){var i;for(i=0;i<levels.length;i++)level('video',levels[i]);for(i=0;i<levels.length;i++)level('audio',levels[i]);
for(i=0;i<SCH.length;i++)scheme(SCH[i]);
one('persistent',{persistentState:'required',sessionTypes:['persistent-license']},function(a){return !!a});
one('distinctive',{distinctiveIdentifier:'required'},function(a){return !!a});
if(out.policy)hdcp()}}
return new Promise(function(res){resolve=res;setTimeout(function(){out.cut=true;res(out)},${DEADLINE_MS + 5000});sys(0);step()}).then(function(o){o.__wall=now()-t0;return o})})()`;

// ---- The matrix, on the laptop ---------------------------------------------------------------------

export type SchemeReading = 'yes' | 'no' | 'ignored' | null;

export interface DrmSystem {
  ks: string;
  /** Granted with no robustness and every codec it takes; null when it didn't answer in time. */
  present: boolean | null;
  initDataTypes: string[];
  /** Per codec the device took, the robustness levels granted ('' is none asked); a level that went unanswered starts with '?'. */
  video: Record<string, string[]>;
  audio: Record<string, string[]>;
  schemes: Record<string, SchemeReading>;
  persistent: boolean | null;
  distinctive: boolean | null;
  /** minHdcpVersion → status, from MediaKeys.getStatusForPolicy; null where the engine has none or it wasn't asked. */
  hdcp: Record<string, string> | null;
  ms: number | null;
}

export interface DrmReport {
  eme: boolean;
  secure: boolean | null;
  /** The engine can ask an HDCP policy (MediaKeys.getStatusForPolicy). */
  policy: boolean;
  /** Key systems that were there. Those that refused are in `absent`. */
  systems: DrmSystem[];
  absent: string[];
  /** Asked before an answer: the deadline cut the probe short. */
  unanswered: string[];
  /** Prefixed EME: canPlayType(type, keySystem) per key system and codec. null when the engine has none. */
  prefixed: Record<string, Record<string, string | null>> | null;
  asked: number;
  timedOut: number;
  cut: boolean;
  ms: number | null;
  wallMs: number | null;
  notes: string[];
}

const rec = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown, max = 120): string | null => (typeof v === 'string' ? v.slice(0, max) : null);
const strs = (v: unknown, n = 16): string[] => (Array.isArray(v) ? v.slice(0, n).map((x) => str(x, 60)).filter((x): x is string => x !== null) : []);
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
const levelMap = (v: unknown, codecs: [string, string][]): Record<string, string[]> => {
  const o = rec(v) ?? {};
  const out: Record<string, string[]> = {};
  for (const [c] of codecs) if (Array.isArray(o[c])) out[c] = strs(o[c], 12);
  return out;
};

export function parseDrm(raw: unknown): DrmReport {
  const o = rec(raw) ?? {};
  const all = (Array.isArray(o.systems) ? o.systems : []).slice(0, KEY_SYSTEMS.length).map(rec).filter((x): x is Record<string, unknown> => !!x);
  const systems: DrmSystem[] = all
    .filter((s) => s.present === true)
    .map((s) => {
      const sch = rec(s.schemes) ?? {};
      const hd = rec(s.hdcp);
      return {
        ks: str(s.ks) ?? '',
        present: true,
        initDataTypes: strs(s.idt),
        video: levelMap(s.video, VIDEO_CODECS),
        audio: levelMap(s.audio, AUDIO_CODECS),
        schemes: Object.fromEntries(SCHEMES.map((k) => [k, sch[k] === 'yes' || sch[k] === 'no' || sch[k] === 'ignored' ? sch[k] : null])) as Record<string, SchemeReading>,
        persistent: bool(s.persistent),
        distinctive: bool(s.distinctive),
        hdcp: hd ? Object.fromEntries(HDCP.filter((v) => typeof hd[v] === 'string').map((v) => [v, str(hd[v], 30)!])) : null,
        ms: num(s.ms),
      };
    });
  const pre = rec(o.prefixed);
  const notes: string[] = [];
  const eme = o.eme === true;
  if (!eme && o.secure === false) notes.push('This page is not a secure context, and an engine offers EME only to one: open it over https (a tunnel, or your own proxy).');
  else if (!eme) notes.push(pre ? 'No unprefixed EME on this engine: the prefixed rows are what canPlayType says with each key system.' : 'No EME on this engine.');
  if (o.cut === true) notes.push('The probe stopped at its deadline: what is missing was not asked.');
  if (num(o.timedOut)) notes.push(`${num(o.timedOut)} requests got no answer within ${ASK_MS / 1000} s; their levels are marked ?.`);
  if (systems.some((s) => Object.values(s.schemes).includes('ignored'))) notes.push('"ignored": the engine granted the request without saying a scheme back, as engines before encryptionScheme do. It says nothing about cbcs either way.');
  return {
    eme,
    secure: bool(o.secure),
    policy: o.policy === true,
    systems,
    absent: all.filter((s) => s.present === false).map((s) => str(s.ks) ?? ''),
    unanswered: all.filter((s) => s.present === null).map((s) => str(s.ks) ?? ''),
    prefixed: pre ? Object.fromEntries(Object.entries(pre).slice(0, PREFIXED.length).map(([k, v]) => [k.slice(0, 60), Object.fromEntries(PREFIXED_CODECS.map(([c]) => [c, str(rec(v)?.[c], 20)]))])) : null,
    asked: num(o.asked) ?? 0,
    timedOut: num(o.timedOut) ?? 0,
    cut: o.cut === true,
    ms: null,
    wallMs: num(o.__wall),
    notes,
  };
}

/** The levels a key system knows, highest first, from its name. */
export const levelsOf = (ks: string): string[] => (/widevine/.test(ks) ? WIDEVINE_LEVELS : /playready/.test(ks) ? PLAYREADY_LEVELS : []);
/** Rank of a level for this key system: 0 is the highest; '' (none asked) ranks below every named one. */
export const rank = (ks: string, level: string): number => {
  const l = levelsOf(ks);
  const i = l.indexOf(level);
  return i >= 0 ? i : l.length;
};
/** The highest level the device grants for a codec, or null when it grants none. */
export function highest(s: DrmSystem, kind: 'video' | 'audio', codec: string): string | null {
  const got = (s[kind][codec] ?? []).filter((l) => !l.startsWith('?'));
  if (!got.length) return null;
  return got.slice().sort((a, b) => rank(s.ks, a) - rank(s.ks, b))[0]!;
}
/** The highest HDCP version the device answers usable for, or null. */
export const hdcpOf = (s: DrmSystem): string | null => (s.hdcp ? (HDCP.filter((v) => s.hdcp![v] === 'usable').pop() ?? null) : null);

// ---- The recorder, on the device -------------------------------------------------------------------

/** The path pages load it from while `drm on`; tlpt serves it. */
export const EME_PATH = '/teleport-eme.js';
export const EME_TAG = `<script src="${EME_PATH}"></script>`;
/** Calls kept per page; past it they are counted. Init data is kept to its first bytes. */
const MAX_EVENTS = 200;
const MAX_INIT = 1024;

/**
 * ES5, loaded after the agent and before the app. Each wrapped method calls the engine's own first
 * and returns what it returned, so the app gets exactly what it would have; the note is taken after,
 * in a helper that catches, and a promise is watched on a branch of its own. A method the engine
 * lacks is left alone. What it writes is in window.__teleportEme, read with EME_READ.
 */
export const EME_SCRIPT = `(function(){
var W=window,P=W.performance;if(W.__teleportEme)return;
var R=W.__teleportEme={ev:[],drop:0,at:location.href.slice(0,300)},keys=[],sess=[],sbs=[];
function now(){return P&&P.now?Math.round(P.now()):new Date().getTime()}
function put(e){if(R.ev.length<${MAX_EVENTS}){R.ev.push(e)}else R.drop++;return e}
function s(v,n){return v===undefined||v===null?null:String(v).slice(0,n||120)}
function list(a){var o=[];if(!a)return o;for(var i=0;i<a.length&&i<16;i++)o.push(s(a[i],40));return o}
function caps(a){var o=[];if(!a)return o;for(var i=0;i<a.length&&i<16;i++){var c=a[i]||{};o.push({type:s(c.contentType),rob:c.robustness===undefined?null:s(c.robustness,40),scheme:c.encryptionScheme===undefined?null:s(c.encryptionScheme,20)})}return o}
function cfg(c){if(!c)return null;return {label:s(c.label,40),idt:list(c.initDataTypes),video:caps(c.videoCapabilities),audio:caps(c.audioCapabilities),di:s(c.distinctiveIdentifier,20),ps:s(c.persistentState,20),st:c.sessionTypes?list(c.sessionTypes):null}}
function err(e){return e?s((e.name||'Error')+(e.message?': '+e.message:''),200):'rejected'}
function bytes(d){try{var u=d instanceof ArrayBuffer?new Uint8Array(d):new Uint8Array(d.buffer,d.byteOffset,d.byteLength);return u}catch(e){return null}}
function b64(d){var u=bytes(d);if(!u)return null;var n=Math.min(u.length,${MAX_INIT}),t='';for(var i=0;i<n;i++)t+=String.fromCharCode(u[i]);try{return {b64:btoa(t),len:u.length}}catch(e){return null}}
function id(arr,o){var i=arr.indexOf(o);if(i<0&&arr.length<64){arr.push(o);i=arr.length-1}return i}
function watch(p,e,ok){var t=now();try{if(p&&typeof p.then==='function')p.then(function(v){try{e.ms=now()-t;if(ok)ok(e,v);else e.ok=true}catch(x){}},function(x){try{e.ms=now()-t;e.err=err(x)}catch(y){}})}catch(x){}}
function wrap(o,name,make){try{var f=o&&o[name];if(typeof f!=='function'||f.__tlpt)return;var w=make(f);w.__tlpt=f;o[name]=w}catch(e){}}
function note(f){try{f()}catch(e){}}
function kid(k){var u=bytes(k),h='';if(!u)return null;for(var i=0;i<u.length&&i<16;i++)h+=(u[i]<16?'0':'')+u[i].toString(16);return h}
function statuses(ss,e){var o=[];try{ss.keyStatuses.forEach(function(a,b){var st=typeof a==='string'?a:b,k=typeof a==='string'?b:a;if(o.length<16)o.push([kid(k),s(st,30)])})}catch(x){}e.keys=o}
function listen(ss,i){try{ss.addEventListener('message',function(m){note(function(){var u=bytes(m.message);put({k:'message',t:now(),s:i,type:s(m.messageType,30),bytes:u?u.length:null})})},false);
ss.addEventListener('keystatuseschange',function(){note(function(){var e=put({k:'keys',t:now(),s:i});statuses(ss,e)})},false);
if(ss.closed&&ss.closed.then)ss.closed.then(function(){note(function(){put({k:'closed',t:now(),s:i})})},function(){})}catch(e){}}
var NP=W.Navigator&&W.Navigator.prototype;
wrap(NP,'requestMediaKeySystemAccess',function(f){return function(ks,cs){var p=f.apply(this,arguments);note(function(){var a=[];for(var i=0;cs&&i<cs.length&&i<8;i++)a.push(cfg(cs[i]));
watch(p,put({k:'access',t:now(),ks:s(ks),asked:a}),function(e,acc){e.ks=s(acc.keySystem)||e.ks;e.got=cfg(acc.getConfiguration())})});return p}});
var AP=W.MediaKeySystemAccess&&W.MediaKeySystemAccess.prototype;
wrap(AP,'createMediaKeys',function(f){return function(){var p=f.apply(this,arguments),ks=s(this.keySystem);note(function(){watch(p,put({k:'mediakeys',t:now(),ks:ks}),function(e,mk){e.mk=id(keys,mk);e.ok=true})});return p}});
var KP=W.MediaKeys&&W.MediaKeys.prototype;
wrap(KP,'setServerCertificate',function(f){return function(c){var p=f.apply(this,arguments),me=this;note(function(){var u=bytes(c);watch(p,put({k:'cert',t:now(),mk:id(keys,me),bytes:u?u.length:null}),function(e,v){e.ok=v!==false})});return p}});
wrap(KP,'createSession',function(f){return function(type){var ss=f.apply(this,arguments),me=this;note(function(){var i=id(sess,ss);put({k:'session',t:now(),s:i,mk:id(keys,me),type:s(type||'temporary',30)});listen(ss,i)});return ss}});
var SP=W.MediaKeySession&&W.MediaKeySession.prototype;
wrap(SP,'generateRequest',function(f){return function(t,d){var p=f.apply(this,arguments),me=this;note(function(){watch(p,put({k:'request',t:now(),s:id(sess,me),idt:s(t,30),init:b64(d)}))});return p}});
wrap(SP,'load',function(f){return function(sid){var p=f.apply(this,arguments),me=this;note(function(){watch(p,put({k:'load',t:now(),s:id(sess,me)}),function(e,v){e.ok=!!v})});return p}});
wrap(SP,'update',function(f){return function(d){var p=f.apply(this,arguments),me=this;note(function(){var u=bytes(d);watch(p,put({k:'update',t:now(),s:id(sess,me),bytes:u?u.length:null}))});return p}});
var MP=W.HTMLMediaElement&&W.HTMLMediaElement.prototype;
wrap(MP,'setMediaKeys',function(f){return function(mk){var p=f.apply(this,arguments);note(function(){watch(p,put({k:'attach',t:now(),mk:mk?id(keys,mk):null}))});return p}});
wrap(MP,'webkitGenerateKeyRequest',function(f){return function(ks,d){var r=f.apply(this,arguments);note(function(){put({k:'access',t:now(),ks:s(ks),prefixed:true,init:b64(d)})});return r}});
wrap(MP,'canPlayType',function(f){return function(t,ks){var r=f.apply(this,arguments);if(ks)note(function(){if(R.ev.length<${MAX_EVENTS / 2})put({k:'canplay',t:now(),type:s(t),ks:s(ks),answer:s(r,20)})});return r}});
var MS=W.MediaSource||W.WebKitMediaSource;
wrap(MS&&MS.prototype,'addSourceBuffer',function(f){return function(t){var sb=f.apply(this,arguments);note(function(){var i=id(sbs,sb);if(i>=0)scans[i]=0;put({k:'source',t:now(),sb:i,type:s(t)})});return sb}});
// The first appends to each buffer, up to 8 and their first 4 KB, looked through for a schm box: the
// scheme the init segment says it is encrypted with. A buffer that has said, or has had 8, costs one lookup.
var scans=[];
function scan(sb,d){var i=sbs.indexOf(sb);if(i<0||scans[i]<0||scans[i]>=8)return;scans[i]++;var u=bytes(d);if(!u)return;
var n=Math.min(u.length,4096),j;for(j=0;j+11<n;j++)if(u[j]===115&&u[j+1]===99&&u[j+2]===104&&u[j+3]===109){
put({k:'scheme',t:now(),sb:i,scheme:String.fromCharCode(u[j+8],u[j+9],u[j+10],u[j+11])});scans[i]=-1;return}}
var BP=W.SourceBuffer&&W.SourceBuffer.prototype;
wrap(BP,'appendBuffer',function(f){return function(d){var r=f.apply(this,arguments),me=this;note(function(){scan(me,d)});return r}});
function media(type){return function(ev){note(function(){var e={k:type,t:now(),idt:s(ev.initDataType,30)};if(ev.initData)e.init=b64(ev.initData);if(ev.errorCode)e.err=s(ev.errorCode.code,20);if(ev.keySystem)e.ks=s(ev.keySystem);put(e)})}}
try{var D=W.document,ty=['encrypted','webkitneedkey','webkitkeyadded','webkitkeyerror'];for(var i=0;i<ty.length;i++)D.addEventListener(ty[i],media(ty[i]),true)}catch(e){}
})();`;

/** Read on the device: the record as JSON, or null when the recorder never ran in this page. */
export const EME_READ = 'JSON.stringify(window.__teleportEme||null)';

// ---- The record, on the laptop ---------------------------------------------------------------------

export interface Cap {
  type: string | null;
  rob: string | null;
  scheme: string | null;
}
export interface Config {
  label: string | null;
  idt: string[];
  video: Cap[];
  audio: Cap[];
  di: string | null;
  ps: string | null;
  st: string[] | null;
}
export interface EmeEvent {
  k: string;
  t: number;
  ms?: number;
  ks?: string | null;
  asked?: (Config | null)[];
  got?: Config | null;
  err?: string | null;
  ok?: boolean;
  prefixed?: boolean;
  mk?: number | null;
  s?: number;
  sb?: number;
  type?: string | null;
  idt?: string | null;
  init?: { b64: string; len: number } | null;
  bytes?: number | null;
  keys?: [string | null, string | null][];
  scheme?: string;
  answer?: string | null;
}
export interface EmeRecord {
  at: string | null;
  events: EmeEvent[];
  dropped: number;
}

const cap = (v: unknown): Cap => {
  const o = rec(v) ?? {};
  return { type: str(o.type), rob: str(o.rob, 40), scheme: str(o.scheme, 20) };
};
const config = (v: unknown): Config | null => {
  const o = rec(v);
  if (!o) return null;
  return {
    label: str(o.label, 40),
    idt: strs(o.idt),
    video: (Array.isArray(o.video) ? o.video : []).slice(0, 16).map(cap),
    audio: (Array.isArray(o.audio) ? o.audio : []).slice(0, 16).map(cap),
    di: str(o.di, 20),
    ps: str(o.ps, 20),
    st: Array.isArray(o.st) ? strs(o.st) : null,
  };
};
const KINDS = new Set(['access', 'mediakeys', 'cert', 'session', 'request', 'load', 'update', 'message', 'keys', 'closed', 'attach', 'canplay', 'source', 'scheme', 'encrypted', 'webkitneedkey', 'webkitkeyadded', 'webkitkeyerror']);

/** The device's record, checked field by field: what a page wrote there is not trusted. */
export function parseRecord(raw: unknown): EmeRecord | null {
  let v = raw;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch {
      return null;
    }
  }
  const o = rec(v);
  if (!o) return null;
  const events: EmeEvent[] = [];
  for (const x of (Array.isArray(o.ev) ? o.ev : []).slice(0, MAX_EVENTS)) {
    const e = rec(x);
    if (!e || typeof e.k !== 'string' || !KINDS.has(e.k)) continue;
    const out: EmeEvent = { k: e.k, t: num(e.t) ?? 0 };
    if (num(e.ms) !== null) out.ms = num(e.ms)!;
    for (const k of ['ks', 'err', 'type', 'idt', 'answer'] as const) if (e[k] !== undefined) out[k] = str(e[k], 200);
    for (const k of ['mk', 's', 'sb', 'bytes'] as const) if (num(e[k]) !== null) out[k] = num(e[k])!;
    if (typeof e.ok === 'boolean') out.ok = e.ok;
    if (e.prefixed === true) out.prefixed = true;
    if (Array.isArray(e.asked)) out.asked = e.asked.slice(0, 8).map(config);
    if (e.got !== undefined) out.got = config(e.got);
    const init = rec(e.init);
    if (init && typeof init.b64 === 'string' && num(init.len) !== null) out.init = { b64: init.b64.slice(0, 2000), len: num(init.len)! };
    if (Array.isArray(e.keys)) out.keys = e.keys.slice(0, 16).map((p) => (Array.isArray(p) ? [str(p[0], 32), str(p[1], 30)] : [null, null]));
    if (typeof e.scheme === 'string' && /^[\x20-\x7e]{4}$/.test(e.scheme)) out.scheme = e.scheme;
    events.push(out);
  }
  return { at: str(o.at, 300), events, dropped: num(o.drop) ?? 0 };
}

const SYSTEM_IDS: Record<string, string> = {
  edef8ba979d64acea3c827dcd51d21ed: 'widevine',
  '9a04f07998404286ab92e65be0885f95': 'playready',
  '1077efecc0b24d02ace33c1e52e2fb4b': 'clearkey',
  '94ce86fb07ff4f43adb893d2fa968ca2': 'fairplay',
};

/** The DRM systems named in cenc init data: each pssh box's system id. */
export function psshSystems(b64: string): string[] {
  const b = Buffer.from(b64, 'base64');
  const out: string[] = [];
  for (let i = 0; i + 28 <= b.length; ) {
    const size = b.readUInt32BE(i);
    if (b.toString('latin1', i + 4, i + 8) !== 'pssh' || size < 28) break;
    const id = b.toString('hex', i + 12, i + 28);
    out.push(SYSTEM_IDS[id] ?? id);
    i += size;
  }
  return [...new Set(out)];
}

// ---- What the device can do, what the app asked for, what it got -----------------------------------

export interface DrmRow {
  /** What the row is about: a key system, then `video avc`, `audio aac`, `scheme`, `session`, `hdcp`. */
  what: string;
  capable: string;
  asked: string;
  got: string;
  /** null: in line. 'gap': the app could ask for more, or asks for what it can't have. 'bad': it will fail or play worse. */
  flag: 'gap' | 'bad' | null;
}

export interface DrmAnswer {
  /** The recorder is set to load in pages. */
  on: boolean;
  /** The page has a record: it loaded with the recorder. */
  recorded: boolean;
  at: string | null;
  /** The key system the app was granted, and the matrix it is compared with (null: no probe). */
  keySystem: string | null;
  matrixFrom: string | null;
  rows: DrmRow[];
  gaps: string[];
  /** Time from the first request to each step, ms on the device. */
  timeline: { what: string; t: number; ms?: number; note?: string }[];
  /** Requests refused before the granted one, and what they cost. */
  refused: { ks: string; err: string | null; ms: number | null }[];
  streams: { type: string | null; scheme: string | null }[];
  pssh: string[];
  sessions: { type: string | null; idt: string | null; statuses: string[] }[];
  dropped: number;
}

const codecOf = (type: string | null): string | null => {
  if (!type) return null;
  const c = /codecs\s*=\s*"?([^",]+)/i.exec(type)?.[1]?.toLowerCase() ?? '';
  if (/^(avc[13]|h264)/.test(c)) return 'avc';
  if (/^(hvc1|hev1|dvh)/.test(c)) return 'hevc';
  if (/^(vp09|vp9)/.test(c)) return 'vp9';
  if (/^av01/.test(c)) return 'av1';
  if (/^mp4a/.test(c)) return 'aac';
  if (/^ec-3/.test(c)) return 'ec-3';
  if (/^ac-3/.test(c)) return 'ac-3';
  if (/^opus/.test(c)) return 'opus';
  return c || null;
};
const shortKs = (ks: string) => KEY_SYSTEMS.find((k) => k.name === ks)?.short ?? ks;
const lvl = (l: string | null | undefined) => (l === null || l === undefined ? '–' : l === '' ? 'none' : l);
/** For a scheme read from an init segment's schm box: cenc and cens are counter mode, cbcs and cbc1 cipher block chaining. */
const schemeName = (s: string) => s.trim();

/**
 * The three columns, and what is out of line between them. `m` is the device's matrix (probe drm);
 * without it the capable column is empty and only what the app asked and got is compared.
 */
export function compareDrm(r: EmeRecord | null, m: DrmReport | null, on: boolean, matrixFrom: string | null = null): DrmAnswer {
  const ev = r?.events ?? [];
  const out: DrmAnswer = { on, recorded: !!r, at: r?.at ?? null, keySystem: null, matrixFrom, rows: [], gaps: [], timeline: [], refused: [], streams: [], pssh: [], sessions: [], dropped: r?.dropped ?? 0 };
  if (!r) return out;
  const accesses = ev.filter((e) => e.k === 'access' && !e.prefixed);
  const granted = accesses.find((e) => e.got);
  const ks = granted?.ks ?? accesses[0]?.ks ?? ev.find((e) => e.k === 'access' && e.prefixed)?.ks ?? null;
  out.keySystem = ks;
  const sys = m?.systems.find((s) => s.ks === ks) ?? null;
  const t0 = ev.find((e) => e.k === 'access')?.t ?? ev[0]?.t ?? 0;

  // What was refused on the way to what was granted, and what it cost.
  const refused = accesses.filter((e) => e.err);
  for (const e of refused) out.refused.push({ ks: e.ks ?? '', err: e.err ?? null, ms: e.ms ?? null });
  const lost = out.refused.reduce((a, x) => a + (x.ms ?? 0), 0);
  // What each refused request was: another key system, or the same one at a level it doesn't grant.
  const said = refused.map((e) => {
    const levels = [...new Set((e.asked ?? []).flatMap((c) => [...(c?.video ?? []), ...(c?.audio ?? [])].map((x) => x.rob ?? '')).filter(Boolean))];
    return [e.ks && e.ks !== granted?.ks ? shortKs(e.ks) : '', levels.length ? `at ${levels.join(', ')}` : ''].filter(Boolean).join(' ') || 'the same';
  });
  if (out.refused.length) out.gaps.push(`${out.refused.length} request${out.refused.length > 1 ? 's' : ''} refused before ${granted ? `${shortKs(granted.ks ?? '')} was granted` : 'any was granted'} (${[...new Set(said)].join('; ')})${lost ? `, ${Math.round(lost)} ms on the device` : ''}.`);
  if (!accesses.length && ev.some((e) => e.k === 'access' && e.prefixed)) out.gaps.push('The app uses prefixed EME (webkitGenerateKeyRequest): it asks for no robustness, scheme or session type, so there is nothing to compare.');

  const asked = granted?.asked ?? accesses[accesses.length - 1]?.asked ?? [];
  const got = granted?.got ?? null;
  const askedCaps = (kind: 'video' | 'audio') => asked.flatMap((c) => c?.[kind] ?? []);

  if (ks) {
    const present = m ? (sys ? 'yes' : m.absent.includes(ks) ? 'no' : '?') : '';
    out.rows.push({ what: shortKs(ks), capable: present, asked: 'yes', got: got ? 'yes' : 'refused', flag: got ? null : 'bad' });
  }
  // Robustness, per codec the app asked for: the highest it asked, what it got, and the highest the device grants.
  for (const kind of ['video', 'audio'] as const) {
    const byCodec = new Map<string, Cap[]>();
    for (const c of askedCaps(kind)) {
      const k = codecOf(c.type) ?? '?';
      byCodec.set(k, [...(byCodec.get(k) ?? []), c]);
    }
    for (const [codec, caps] of byCodec) {
      const levels = [...new Set(caps.map((c) => c.rob ?? ''))];
      const top = ks ? levels.slice().sort((a, b) => rank(ks, a) - rank(ks, b))[0]! : levels[0]!;
      const g = got?.[kind].find((c) => codecOf(c.type) === codec);
      const can = sys ? highest(sys, kind, codec) : null;
      let flag: DrmRow['flag'] = null;
      if (ks && got && !g) flag = 'bad';
      else if (ks && can !== null && g && rank(ks, g.rob ?? '') > rank(ks, can)) {
        flag = 'gap';
        out.gaps.push(`The app asks ${lvl(top)} for ${kind} ${codec}${levels.length > 1 ? ` (of ${levels.map(lvl).join(', ')})` : ''} and gets ${lvl(g.rob)}; the device grants up to ${lvl(can)}${kind === 'video' ? ', which a licence may need for HD and above' : ''}.`);
      } else if (ks && sys && can === null && levelsOf(ks).length) {
        flag = 'bad';
        out.gaps.push(`The app asks for ${kind} ${codec}, which ${shortKs(ks)} on this device grants at no level.`);
      }
      if (ks && levels.length === 1 && levels[0] === '' && levelsOf(ks).length) out.gaps.push(`The app asks ${kind} ${codec} with no robustness: the CDM picks for it, and the licence server may then refuse HD.`);
      out.rows.push({ what: `${kind} ${codec}`, capable: sys ? lvl(can) : '', asked: levels.map(lvl).join(', '), got: g ? lvl(g.rob) : got ? 'not granted' : '–', flag });
    }
  }

  // Schemes: what the app asked for, what the device does, and what the stream is.
  const askedSchemes = [...new Set([...askedCaps('video'), ...askedCaps('audio')].map((c) => c.scheme).filter((x): x is string => !!x))];
  const gotSchemes = [...new Set([...(got?.video ?? []), ...(got?.audio ?? [])].map((c) => c.scheme).filter((x): x is string => !!x))];
  for (const e of ev.filter((x) => x.k === 'source')) out.streams.push({ type: e.type ?? null, scheme: ev.find((x) => x.k === 'scheme' && x.sb === e.sb)?.scheme ?? null });
  const streamSchemes = [...new Set(out.streams.map((s) => s.scheme).filter((x): x is string => !!x).map(schemeName))];
  if (askedSchemes.length || streamSchemes.length) {
    const canSchemes = sys ? SCHEMES.map((s) => `${s} ${sys.schemes[s] ?? '?'}`).join(', ') : '';
    let flag: DrmRow['flag'] = null;
    const cbcsLike = (s: string) => s === 'cbcs' || s === 'cbc1';
    const ctrLike = (s: string) => s === 'cenc' || s === 'cens';
    const missing = streamSchemes.filter((s) => askedSchemes.length && !askedSchemes.some((a) => a === s || (cbcsLike(a) && cbcsLike(s)) || (ctrLike(a) && ctrLike(s))));
    if (missing.length) {
      flag = 'bad';
      out.gaps.push(`The app asks only ${askedSchemes.join(', ')}; the stream is ${missing.join(', ')}.${sys && Object.values(sys.schemes).includes('ignored') ? ' This engine ignores encryptionScheme, so it granted the request anyway: whether it can decrypt the stream is for verify to say.' : ''}`);
    } else if (sys && streamSchemes.some((s) => cbcsLike(s)) && sys.schemes.cbcs === 'no') {
      flag = 'bad';
      out.gaps.push(`The stream is cbcs, and ${shortKs(ks ?? '')} on this device refuses cbcs.`);
    }
    out.rows.push({ what: 'scheme', capable: canSchemes, asked: askedSchemes.join(', ') || 'not said', got: gotSchemes.join(', ') || (got ? 'not said back' : '–'), flag });
    if (streamSchemes.length) out.rows.push({ what: 'stream', capable: '', asked: '', got: streamSchemes.join(', '), flag: null });
  }

  // Sessions: the types the app asked for and used, against what the device grants.
  const askedSt = [...new Set(asked.flatMap((c) => c?.st ?? []))];
  const usedSt = [...new Set(ev.filter((e) => e.k === 'session').map((e) => e.type ?? 'temporary'))];
  if (askedSt.length || usedSt.length) {
    const wantsPersistent = [...askedSt, ...usedSt].some((x) => /persistent/.test(x));
    const flag = wantsPersistent && sys && sys.persistent === false ? 'bad' : null;
    if (flag) out.gaps.push(`The app asks for persistent-license sessions, which ${shortKs(ks ?? '')} on this device refuses.`);
    out.rows.push({ what: 'sessions', capable: sys ? (sys.persistent ? 'temporary, persistent-license' : sys.persistent === false ? 'temporary' : '?') : '', asked: askedSt.join(', ') || 'not said', got: usedSt.join(', ') || 'none made', flag });
  }
  if (asked.some((c) => c?.di === 'required')) {
    const flag = sys && sys.distinctive === false ? 'bad' : null;
    if (flag) out.gaps.push(`The app requires a distinctive identifier, which ${shortKs(ks ?? '')} on this device refuses.`);
    out.rows.push({ what: 'identifier', capable: sys ? (sys.distinctive ? 'can be required' : sys.distinctive === false ? 'not allowed' : '?') : '', asked: 'required', got: got?.di ?? '–', flag });
  }

  // Init data: what the stream carries for which DRM, and the key statuses each session got.
  const inits = ev.filter((e) => e.init && (e.k === 'request' || e.k === 'encrypted') && (e.idt === 'cenc' || e.idt === null || e.idt === undefined));
  out.pssh = [...new Set(inits.flatMap((e) => psshSystems(e.init!.b64)))];
  if (ks && out.pssh.length && !out.pssh.includes(shortKs(ks).replace(/\..*| .*/, ''))) out.gaps.push(`The stream's init data names ${out.pssh.join(', ')}; the app was granted ${shortKs(ks)}.`);
  for (const e of ev.filter((x) => x.k === 'session')) {
    const req = ev.find((x) => x.k === 'request' && x.s === e.s);
    const sts = [...new Set(ev.filter((x) => x.k === 'keys' && x.s === e.s).flatMap((x) => (x.keys ?? []).map(([, st]) => st ?? '?')))];
    out.sessions.push({ type: e.type ?? null, idt: req?.idt ?? null, statuses: sts });
  }
  const statuses = [...new Set(out.sessions.flatMap((s) => s.statuses))];
  const hdcp = sys ? hdcpOf(sys) : null;
  if (statuses.includes('output-restricted')) out.gaps.push(`A key is output-restricted: the licence needs more output protection than the screen has${hdcp ? ` (the device answers usable up to HDCP ${hdcp})` : ''}.`);
  if (statuses.includes('internal-error')) out.gaps.push('A key reported internal-error: the CDM failed on it.');
  if (statuses.length) out.rows.push({ what: 'keys', capable: sys?.hdcp ? `hdcp ${hdcp ?? 'none usable'}` : '', asked: '', got: statuses.join(', '), flag: statuses.some((s) => s !== 'usable' && s !== 'expired' && s !== 'released') ? 'bad' : null });

  // Codecs played through MSE that the granted configuration doesn't name.
  if (got) {
    for (const s of out.streams) {
      const c = codecOf(s.type);
      const kind = /^audio/.test(s.type ?? '') ? 'audio' : 'video';
      if (c && !got[kind].some((g) => codecOf(g.type) === c)) out.gaps.push(`The page plays ${kind} ${c}, which the granted configuration doesn't name: ask for it, or the CDM may not decrypt it.`);
    }
  }

  // When each step happened, from the first request on.
  const at = (e: EmeEvent) => Math.round(e.t - t0);
  const firstOf = (k: string, pred: (e: EmeEvent) => boolean = () => true) => ev.find((e) => e.k === k && pred(e));
  const steps: [string, EmeEvent | undefined][] = [
    ['first request', firstOf('access')],
    ['granted', granted],
    ['MediaKeys', firstOf('mediakeys', (e) => !!e.ok)],
    ['certificate', firstOf('cert')],
    ['attached', firstOf('attach')],
    ['session', firstOf('session')],
    ['licence request', firstOf('message')],
    ['licence in', firstOf('update')],
    ['key usable', firstOf('keys', (e) => (e.keys ?? []).some(([, st]) => st === 'usable'))],
  ];
  for (const [what, e] of steps) if (e) out.timeline.push({ what, t: at(e), ...(e.ms !== undefined ? { ms: e.ms } : {}), ...(e.err ? { note: e.err.split(':')[0]! } : {}) });
  return out;
}
