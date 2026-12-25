import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, extname, join, relative, resolve, sep } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { analyzeThemes, parseTokens, type Options, type Themes } from './cssTokens.js';
import { assertFixMode, inlineSvgs, inspectSvg, normalizeDarkColor, svgAuditor, type FixMode } from './svgAudit.js';

const backupFolder='.svg-theme-audit-backups', marker='.svg-theme-audit-backup';
const ignore=new Set(['node_modules','.git','.next','.nuxt','.cache','.turbo','.output','.scratch','.vite','out','dist','build','coverage','vendor',backupFolder]);
const hosts=new Set(['.html','.vue','.tsx','.jsx']);
const styles=new Set(['.css','.scss']);

export function normCase(p: string) {
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

function realResolve(target: string): string {
  const abs = resolve(target);
  try { return realpathSync(abs); }
  catch {
    const parent = dirname(abs);
    if (parent === abs) return abs;
    return join(realResolve(parent), abs.slice(parent.length).replace(/^[\\/]+/, ''));
  }
}

function* files(root:string,skip?:string,dir=root):Generator<string> {
  if((skip && normCase(dir)===normCase(skip)) || existsSync(join(dir,marker))) return;
  const entries=readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
  for(const entry of entries) {
    if(entry.isSymbolicLink() || ignore.has(entry.name.toLowerCase())) continue;
    const path=join(dir,entry.name);
    if(entry.isDirectory()) yield* files(root,skip,path);
    else if(entry.isFile()) yield relative(root,path).split(sep).join('/');
  }
}

export function scan(dir:string,options:Options={}) {
  const root=realpathSync(dir);
  const themes:Themes={base:{},light:{},dark:{}};
  const sources:{path:string;source:string;inline:boolean}[]=[];
  let scannedFiles=0;
  for(const path of files(root)) {
    const ext=extname(path).toLowerCase();
    if(!hosts.has(ext) && !styles.has(ext) && ext!=='.svg') continue;
    const text=readFileSync(join(root,path),'utf8');
    scannedFiles++;
    if(styles.has(ext)) parseTokens(text,themes);
    else if(ext==='.svg') sources.push({path,source:text,inline:false});
    else {
      for(const m of text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) parseTokens(m[1],themes);
      inlineSvgs(text).forEach((source,i)=>sources.push({source,path:path+'#'+(i+1),inline:true}));
    }
  }
  const analysis=analyzeThemes(themes,options);
  const {audit,current}=svgAuditor(themes,analysis,options.apca,options.allowColors);
  const svgs=sources.map(({source,path,inline})=>audit(source,path,inline,analysis.issues));
  const errors=analysis.issues.filter(i=>i.severity==='error').length;
  const warnings=analysis.issues.filter(i=>i.severity==='warning').length;
  const infos=analysis.issues.filter(i=>i.severity==='info').length;
  const summary={scannedFiles,svgs:svgs.length,pairs:analysis.pairs.length,errors,
    warnings,...(infos?{infos}:{}),fixable:svgs.filter(s=>!s.skipReason).length};
  return {summary,...analysis,current,svgs};
}
export type Audit=ReturnType<typeof scan>;

interface Change {path:string;original:Buffer;replacement:string;mode:number}
export interface FixOptions {apply?:boolean;backupDir?:string;mode?:FixMode;darkColor?:string}

// Check each existing path component before writing to a backup location.
function ensureDirectory(path:string,create=false) {
  const parent=dirname(path);
  if(parent!==path) ensureDirectory(parent,create);
  const stat=lstatSync(path,{throwIfNoEntry:false});
  if(!stat && create) mkdirSync(path);
  else if(!stat?.isDirectory() || stat.isSymbolicLink()) throw new Error('Unsafe directory: '+path);
}

function regularFile(path:string) {
  const stat=lstatSync(path);
  if(!stat.isFile() || stat.nlink!==1) throw new Error('Unsafe file: '+path);
  return stat;
}

function replace(path:string,change:Change) {
  const tmp=path+'.'+randomUUID()+'.tmp';
  ensureDirectory(dirname(path));
  regularFile(path);
  if(!readFileSync(path).equals(change.original))
    throw new Error('Source changed during operation: '+path);
  writeFileSync(tmp,change.replacement,{flag:'wx',mode:change.mode});
  try {renameSync(tmp,path)}
  catch(error) {unlinkSync(tmp);throw error}
}

function contains(parent:string,path:string) {
  const rel=relative(normCase(parent),normCase(path));
  return !isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+sep);
}

function locations(dir:string,backupDir?:string) {
  const root=realpathSync(dir);
  const backup=backupDir!==undefined?realResolve(backupDir):join(root,backupFolder);
  if(contains(backup,root))
    throw new Error('Backup must not contain the source directory');
  return {root,backup};
}

const manifestName='manifest.json';
const digest=(data:Buffer)=>createHash('sha256').update(data).digest('hex');
interface Entry {path:string;sha256:string}

// The manifest uses portable slash-separated paths, even on Windows.
function validatePath(path:string) {
  if(typeof path!=='string' || extname(path).toLowerCase()!=='.svg' ||
    path.split('/').some(p=>!p || /[\\:\x00-\x1f]|[. ]$/.test(p) || ignore.has(p.toLowerCase()) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(p)))
    throw new Error('Unsafe SVG path in backup: '+path);
}

export function fix(dir:string,options:FixOptions={}) {
  const {root,backup}=locations(dir,options.backupDir);
  const fixMode=assertFixMode(options.mode);
  if(fixMode!=='media-query' && options.darkColor!==undefined)
    throw new Error('--dark-color is only supported with --mode media-query');
  const darkColor=fixMode==='media-query'?normalizeDarkColor(options.darkColor):undefined;
  const changes:Change[]=[], skipped:{path:string;reason:string}[]=[];
  for(const path of files(root,backup)) {
    if(extname(path).toLowerCase()!=='.svg') continue;
    const file=join(root,path), original=readFileSync(file);
    const source=original.toString('utf8');
    const {replacement,skipReason}=inspectSvg(source,path,false,{mode:fixMode,darkColor});
    const stat=lstatSync(file);
    if(!replacement || !Buffer.from(source).equals(original) || stat.nlink>1)
      skipped.push({path,reason:skipReason ?? 'invalid encoding or hard link'});
    else changes.push({path,original,replacement,mode:stat.mode});
  }
  if(options.apply && changes.length) {
    for(const change of changes) validatePath(change.path);
    ensureDirectory(backup,true);
    if(readdirSync(backup).length) throw new Error('Backup already exists. Choose an empty directory: '+backup);
    writeFileSync(join(backup,marker),'svg-theme-audit\n',{flag:'wx'});
    for(const {path} of changes) {
      const target=join(backup,path);
      ensureDirectory(dirname(target),true);
    }
    // Complete the backup pass before making the first source edit.
    for(const change of changes)
      writeFileSync(join(backup,change.path),change.original,{flag:'wx',mode:change.mode});
    const files=changes.map(({path,original})=>({path,sha256:digest(original)}));
    const manifest=fixMode==='media-query'?{version:1,root,mode:fixMode,darkColor,files}:{version:1,root,files};
    writeFileSync(join(backup,manifestName),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});
    const qArg=(v:string)=>/[\s"'`]/.test(v)?`"${v.replaceAll('"','\\"')}"`:v;
    const backupFlag=options.backupDir!==undefined?` --backup-dir ${qArg(options.backupDir)}`:'';
    const undoCmd=`svg-theme-audit rollback ${qArg(dir)}${backupFlag}`;
    for(const change of changes) {
      try { replace(join(root,change.path),change); }
      catch(error) {
        const msg=error instanceof Error?error.message:String(error);
        throw new Error(`${msg}\nBackup is intact. Restore with: ${undoCmd}`,{cause:error});
      }
    }
  }
  return {apply:!!options.apply,backup,mode:fixMode,...(darkColor?{darkColor}:{}),paths:changes.map(c=>c.path),skipped};
}

function readManifest(root:string,backup:string):{files:Entry[];mode:FixMode;darkColor?:string} {
  ensureDirectory(backup);
  const tag=join(backup,marker), manifest=join(backup,manifestName);
  regularFile(tag);
  if(readFileSync(tag,'utf8')!=='svg-theme-audit\n') throw new Error('Invalid backup marker');
  regularFile(manifest);
  let data;
  try { data=JSON.parse(readFileSync(manifest,'utf8')); }
  catch { throw new Error('Invalid backup manifest JSON: '+manifest); }
  if(data?.version!==1 || data.root!==root || !Array.isArray(data.files) || !data.files.length)
    throw new Error('Invalid backup manifest or wrong source directory');
  const mode:FixMode=data.mode ?? 'currentColor';
  if(mode!=='currentColor' && mode!=='media-query') throw new Error('Invalid backup manifest mode');
  const darkColor=mode==='media-query'?normalizeDarkColor(data.darkColor):undefined;
  const seen=new Set<string>();
  for(const entry of data.files) {
    if(typeof entry?.sha256!=='string' || !/^[a-f0-9]{64}$/.test(entry.sha256))
      throw new Error('Invalid backup manifest entry');
    validatePath(entry.path);
    const key=normCase(entry.path);
    if(seen.has(key) || contains(backup,join(root,entry.path))) throw new Error('Invalid backup path: '+entry.path);
    seen.add(key);
  }
  return {files:data.files,mode,darkColor};
}

export function rollback(dir:string,options:Pick<FixOptions,'backupDir'>={}) {
  const {root,backup}=locations(dir,options.backupDir);
  const changes:Change[]=[];
  const {files:entries,mode:fixMode,darkColor}=readManifest(root,backup);
  // Verify the entire batch before writing. Derive the expected edit from the
  // original SVG so a manifest cannot authorize overwriting unrelated data.
  for(const {path,sha256} of entries) {
    const saved=join(backup,path), file=join(root,path);
    ensureDirectory(dirname(saved));
    ensureDirectory(dirname(file));
    regularFile(saved);
    const {mode}=regularFile(file);
    const bytes=readFileSync(saved), source=bytes.toString('utf8');
    const {replacement}=inspectSvg(source,path,false,{mode:fixMode,darkColor});
    if(digest(bytes)!==sha256 || !Buffer.from(source).equals(bytes) || !replacement)
      throw new Error('Invalid backup SVG: '+path);
    const current=readFileSync(file);
    if(current.equals(bytes)) continue; // Already restored or apply was interrupted.
    if(!current.equals(Buffer.from(replacement))) throw new Error('Source changed since fix: '+path);
    changes.push({path,original:current,replacement:source,mode});
  }
  for(const change of changes) replace(join(root,change.path),change);
  return {backup,paths:changes.map(c=>c.path)};
}
