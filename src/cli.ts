import { parseArgs } from 'node:util';
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { fix, scan, reportHtml } from './index.js';

const usage=`svg-theme-audit

  scan <dir> [--json] [--ci] [--report audit.html] [--light-bg COLOR] [--dark-bg COLOR]
  fix  <dir> [--dry-run | --apply] [--backup-dir DIR]

Fix previews changes by default. Apply backs up originals under <dir>/.svg-theme-audit-backups.
Exit codes   0 success   1 CI contrast errors   2 usage or I/O error`;

export function run(argv:string[]) {
  const [command,...args]=argv;
  if(command==='--help'||command==='-h') { console.log(usage); return 0 }
  if(command!=='scan' && command!=='fix') throw new Error(usage);
  const flag={type:'boolean'} as const, value={type:'string'} as const;
  const help={...flag,short:'h'};
  function directory(positionals:string[]) {
    if(positionals.length!==1 || !positionals[0]) throw new Error(usage);
    return positionals[0];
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
  const {values,positionals}=parseArgs({args,options:{help,json:flag,report:value,ci:flag,'light-bg':value,'dark-bg':value},allowPositionals:true});
  if(values.help) {console.log(usage);return 0}
  const audit=scan(directory(positionals),{lightBg:values['light-bg'],darkBg:values['dark-bg']});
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
  }
  return values.ci && audit.summary.errors?1:0;
}
