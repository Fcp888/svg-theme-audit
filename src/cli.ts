import { parseArgs } from 'node:util';
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fix, rollback, scan, reportHtml, reportMarkdown, reportSarif } from './index.js';
import { markdownHeading } from './lib/report.js';

const usage=`svg-theme-audit

  scan <dir> [--json] [--ci] [--apca] [--report audit.html] [--markdown PATH]
             [--sarif PATH [--force]] [--allow-color HEX ...] [--light-bg COLOR] [--dark-bg COLOR]
  fix  <dir> [--dry-run | --apply] [--mode currentColor|media-query] [--dark-color HEX] [--backup-dir DIR]
  rollback <dir> [--backup-dir DIR]

Markdown appends to GITHUB_STEP_SUMMARY. APCA Lc is informational only.
SARIF writes 2.1.0 JSON for code scanning and refuses overwrite unless --force is passed.
Fix previews changes by default. Apply backs up originals under <dir>/.svg-theme-audit-backups.
Exit codes   0 success   1 CI contrast errors   2 usage or I/O error`;

function writeMarkdown(path:string,content:string) {
  const summary=process.env.GITHUB_STEP_SUMMARY;
  const append=summary && (process.platform==='win32'
    ? resolve(path).toLowerCase()===resolve(summary).toLowerCase()
    : resolve(path)===resolve(summary));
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
    const {values,positionals}=parseArgs({args,options:{help,apply:flag,'dry-run':flag,'backup-dir':value,mode:value,'dark-color':value},allowPositionals:true});
    if(values.help) {console.log(usage);return 0}
    const dir=directory(positionals);
    if(values.apply && values['dry-run']) throw new Error('Choose either --apply or --dry-run');
    const mode=values.mode ?? 'currentColor';
    if(mode!=='currentColor' && mode!=='media-query') throw new Error('Invalid --mode: use currentColor or media-query');
    const result=fix(dir,{apply:values.apply,backupDir:values['backup-dir'],mode,darkColor:values['dark-color']});
    for(const path of result.paths) console.log(result.apply?'Updated':'Would update',path);
    console.log(`${result.apply?'Applied':'Dry run'} (${result.mode}) · ${result.paths.length} eligible · ${result.skipped.length} skipped`);
    if(result.paths.length) console.log('Backup location',result.backup);
    return 0;
  }
  const {values,positionals}=parseArgs({args,options:{
    help,json:flag,report:value,markdown:value,sarif:value,force:flag,
    apca:flag,ci:flag,'light-bg':value,'dark-bg':value,
    'allow-color':{type:'string',multiple:true},
  },allowPositionals:true});
  if(values.help) {console.log(usage);return 0}
  if(values.force && values.sarif===undefined) throw new Error('--force requires --sarif');
  const audit=scan(directory(positionals),{
    lightBg:values['light-bg'],darkBg:values['dark-bg'],apca:values.apca,allowColors:values['allow-color'],
  });
  if(values.markdown!==undefined) writeMarkdown(values.markdown,reportMarkdown(audit));
  if(values.sarif!==undefined) {
    const path=values.sarif;
    const stat=lstatSync(path,{throwIfNoEntry:false});
    if(stat && (!values.force || !stat.isFile() || stat.nlink!==1))
      throw new Error('Refusing to overwrite existing SARIF path: '+path);
    writeFileSync(path,reportSarif(audit),{flag:stat?'w':'wx'});
  }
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
    const infoPart=s.infos?` · ${s.infos} info`:'';
    console.log(`${s.svgs} SVGs · ${s.pairs} token pairs · ${s.errors} errors · ${s.warnings} warnings${infoPart} · ${s.fixable} fixable`);
    if(values.report) console.log('Report saved to',values.report);
    if(values.markdown) console.log('Markdown saved to',values.markdown);
    if(values.sarif) console.log('SARIF saved to',values.sarif);
  }
  return values.ci && audit.summary.errors?1:0;
}
