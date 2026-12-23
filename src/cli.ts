import { parseArgs } from 'node:util';
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fix, rollback, scan, reportHtml, reportMarkdown } from './index.js';
import { markdownHeading } from './lib/report.js';

const usage=`svg-theme-audit

  scan <dir> [--json] [--ci] [--apca] [--report audit.html] [--markdown PATH]
             [--light-bg COLOR] [--dark-bg COLOR]
  fix  <dir> [--dry-run | --apply] [--backup-dir DIR]
  rollback <dir> [--backup-dir DIR]

Markdown appends to GITHUB_STEP_SUMMARY. APCA Lc is informational only.
Fix previews changes by default. Apply backs up originals under <dir>/.svg-theme-audit-backups.
Exit codes   0 success   1 CI contrast errors   2 usage or I/O error`;

function writeMarkdown(path:string,content:string) {
  const summary=process.env.GITHUB_STEP_SUMMARY;
  const append=summary && resolve(path)===resolve(summary);
  const stat=lstatSync(path,{throwIfNoEntry:false});
  if(stat && (!stat.isFile() || stat.nlink!==1 ||
    (!append && stat.size && !readFileSync(path,'utf8').startsWith(markdownHeading+'\n'))))
    throw new Error('Refusing to overwrite an unrelated file: '+path);
  writeFileSync(path,append && stat?.size?'\n\n'+content:content,{flag:!stat?'wx':append?'a':'w'});
}

export function run(argv:string[]) {
  const [command,...args]=argv;
  if(command==='--help'||command==='-h') { console.log(usage); return 0 }
  if(command!=='scan' && command!=='fix' && command!=='rollback') throw new Error(usage);
  const flag={type:'boolean'} as const, value={type:'string'} as const;
  const help={...flag,short:'h'};
  function directory(positionals:string[]) {
    if(positionals.length!==1 || !positionals[0]) throw new Error(usage);
    return positionals[0];
  }
  if(command==='rollback') {
    const {values,positionals}=parseArgs({args,options:{help,'backup-dir':value},allowPositionals:true});
    if(values.help) {console.log(usage);return 0}
    const result=rollback(directory(positionals),{backupDir:values['backup-dir']});
    for(const path of result.paths) console.log('Restored',path);
    console.log(`Restored ${result.paths.length} SVGs`);
    return 0;
  }
  if(command==='fix') {
    const {values,positionals}=parseArgs({args,options:{help,apply:flag,'dry-run':flag,'backup-dir':value},allowPositionals:true});
    if(values.help) {console.log(usage);return 0}
    const dir=directory(positionals);
    if(values.apply && values['dry-run']) throw new Error('Choose either --apply or --dry-run');
    const result=fix(dir,{apply:values.apply,backupDir:values['backup-dir']});
    for(const path of result.paths) console.log(result.apply?'Updated':'Would update',path);
    console.log(`${result.apply?'Applied':'Dry run'} · ${result.paths.length} eligible · ${result.skipped.length} skipped`);
    if(result.paths.length) console.log('Backup location',result.backup);
    return 0;
  }
  const {values,positionals}=parseArgs({args,options:{help,json:flag,report:value,markdown:value,apca:flag,ci:flag,'light-bg':value,'dark-bg':value},allowPositionals:true});
  if(values.help) {console.log(usage);return 0}
  const audit=scan(directory(positionals),{lightBg:values['light-bg'],darkBg:values['dark-bg'],apca:values.apca});
  if(values.markdown!==undefined) writeMarkdown(values.markdown,reportMarkdown(audit));
  if(values.report!==undefined) {
    const path=values.report;
    if(!/\.html?$/i.test(path)) throw new Error('Use an .html or .htm report path');
    if(existsSync(path)) {
      const stat=lstatSync(path);
      if(!stat.isFile() || stat.nlink!==1 || !readFileSync(path,'utf8').includes('<title>Theme contrast · svg-theme-audit</title>'))
        throw new Error('Refusing to overwrite an unrelated file: '+path);
      writeFileSync(path,reportHtml(audit));
    } else writeFileSync(path,reportHtml(audit),{flag:'wx'});
  }
  if(values.json) console.log(JSON.stringify(audit,(key,v)=>key==='markup'?undefined:v,2));
  else {
    for(const issue of audit.issues)
      console.log([issue.severity,issue.code,issue.mode,issue.target,issue.ratio?.toFixed(2)].filter(Boolean).join('  '));
    const s=audit.summary;
    console.log(`${s.svgs} SVGs · ${s.pairs} token pairs · ${s.errors} errors · ${s.warnings} warnings · ${s.fixable} fixable`);
    if(values.report) console.log('Report saved to',values.report);
    if(values.markdown) console.log('Markdown saved to',values.markdown);
  }
  return values.ci && audit.summary.errors?1:0;
}
