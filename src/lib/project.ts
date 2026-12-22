import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, extname, join, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { analyzeThemes, parseTokens, type Options, type Themes } from './cssTokens.js';
import { inlineSvgs, inspectSvg, svgAuditor } from './svgAudit.js';

const backupFolder='.svg-theme-audit-backups', marker='.svg-theme-audit-backup';
const ignore=new Set(['node_modules','.git','.next','.nuxt','.cache','.turbo','.output','.scratch','.vite','out','dist','build','coverage','vendor',backupFolder]);
const hosts=new Set(['.html','.vue','.tsx','.jsx']);
const styles=new Set(['.css','.scss']);

function* files(root:string,skip?:string,dir=root):Generator<string> {
  if(dir===skip || existsSync(join(dir,marker))) return;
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
  const {audit,current}=svgAuditor(themes,analysis);
  const svgs=sources.map(({source,path,inline})=>audit(source,path,inline,analysis.issues));
  const errors=analysis.issues.filter(i=>i.severity==='error').length;
  const summary={scannedFiles,svgs:svgs.length,pairs:analysis.pairs.length,errors,
    warnings:analysis.issues.length-errors,fixable:svgs.filter(s=>!s.skipReason).length};
  return {summary,...analysis,current,svgs};
}
export type Audit=ReturnType<typeof scan>;

interface Change {path:string;original:Buffer;replacement:string;mode:number}
export interface FixOptions {apply?:boolean;backupDir?:string}

// Check each existing path component before writing to a backup location.
function ensureDirectory(path:string) {
  const parent=dirname(path);
  if(parent!==path) ensureDirectory(parent);
  const stat=lstatSync(path,{throwIfNoEntry:false});
  if(!stat) mkdirSync(path);
  else if(stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('Unsafe backup path: '+path);
}

function replace(path:string,change:Change) {
  const tmp=path+'.'+randomUUID()+'.tmp';
  if(lstatSync(path).isSymbolicLink() || !readFileSync(path).equals(change.original))
    throw new Error('Source changed during fix: '+path);
  writeFileSync(tmp,change.replacement,{flag:'wx',mode:change.mode});
  try {renameSync(tmp,path)}
  catch(error) {unlinkSync(tmp);throw error}
}

export function fix(dir:string,options:FixOptions={}) {
  const root=realpathSync(dir);
  const backup=options.backupDir!==undefined?resolve(options.backupDir):join(root,backupFolder);
  const inside=relative(backup,root);
  if(!inside || (!isAbsolute(inside) && inside!=='..' && !inside.startsWith('..'+sep)))
    throw new Error('Backup must not contain the source directory');
  const changes:Change[]=[], skipped:{path:string;reason:string}[]=[];
  for(const path of files(root,backup)) {
    if(extname(path).toLowerCase()!=='.svg') continue;
    const file=join(root,path), original=readFileSync(file);
    const source=original.toString('utf8');
    const {replacement,skipReason}=inspectSvg(source,path);
    const stat=lstatSync(file);
    if(!replacement || !Buffer.from(source).equals(original) || stat.nlink>1)
      skipped.push({path,reason:skipReason ?? 'invalid encoding or hard link'});
    else changes.push({path,original,replacement,mode:stat.mode});
  }
  if(options.apply && changes.length) {
    ensureDirectory(backup);
    if(!existsSync(join(backup,marker))) {
      if(readdirSync(backup).length) throw new Error('Choose an empty backup directory: '+backup);
      writeFileSync(join(backup,marker),'svg-theme-audit\n',{flag:'wx'});
    }
    for(const {path} of changes) {
      const target=join(backup,path);
      ensureDirectory(dirname(target));
      if(lstatSync(target,{throwIfNoEntry:false})) throw new Error('Backup already exists: '+target);
    }
    // Complete the backup pass before making the first source edit.
    for(const change of changes)
      writeFileSync(join(backup,change.path),change.original,{flag:'wx',mode:change.mode});
    for(const change of changes) replace(join(root,change.path),change);
  }
  return {apply:!!options.apply,backup,paths:changes.map(c=>c.path),skipped};
}
