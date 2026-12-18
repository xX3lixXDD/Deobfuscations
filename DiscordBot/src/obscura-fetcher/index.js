'use strict';

const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {runProcess}=require('../process-runner');

const ROOT=__dirname;
const DEFAULT_MAX_BYTES=8*1024*1024;
function safeProfile(env){
  return {
    uid:typeof env.OBSCURA_UID==='string'?env.OBSCURA_UID:'0',
    place_id:typeof env.OBSCURA_PLACE_ID==='string'?env.OBSCURA_PLACE_ID:'0',
    player:typeof env.OBSCURA_PLAYER==='string'?env.OBSCURA_PLAYER:'',
    executor:typeof env.OBSCURA_EXECUTOR==='string'?env.OBSCURA_EXECUTOR:'',
    hwid:typeof env.OBSCURA_HWID==='string'?env.OBSCURA_HWID:'',
  };
}
async function fetchLoader(url,{dir,timeoutMs=30000,maxBytes=DEFAULT_MAX_BYTES,scriptKey='',env=process.env,run=runProcess}={}){
  const workDir=dir||await fs.mkdtemp(path.join(os.tmpdir(),'obscura-fetch-'));
  await fs.chmod(workDir,0o700);
  const output=path.join(workDir,'fetch-result');
  const configPath=path.join(workDir,'obscura-runtime.json');
  const pageOrigin=env.OBSCURA_PAGE_ORIGIN||'https://obscuravm.com';
  const job=env.OBSCURA_JOB_ID||'';
  const failureSuffix=env.OBSCURA_FAILURE_SUFFIX||'';
  const pageContext={origin:pageOrigin,job:job||'not-configured',failure_suffix:failureSuffix||'not-configured'};
  await fs.writeFile(configPath,JSON.stringify({version:1,profile:safeProfile(env),page_context:pageContext}),{mode:0o600,flag:'wx'});
  const script=path.join(ROOT,'fetch.py');
  const args=[script,url,'--output',output,'--config',configPath,'--timeout',String(Math.min(30,Math.max(1,timeoutMs/1000))),'--max-response-bytes',String(Math.min(DEFAULT_MAX_BYTES,maxBytes))];
  if(scriptKey)args.push('--script-key',scriptKey);
  if(!(job&&failureSuffix))args.push('--payload-only');
  try{
    const command=env.OBSCURA_FETCHER_PYTHON||env.PYTHON_BIN||'python3';
    const result=await run(command,args,{cwd:ROOT,timeoutMs,maxOutputBytes:Math.min(maxBytes,1024*1024),
      env:{PATH:env.PATH||'/usr/local/bin:/usr/bin:/bin',PYTHONPATH:[env.GOOFY_DEPS,env.PYTHONPATH].filter(Boolean).join(path.delimiter),PYTHONDONTWRITEBYTECODE:'1',PYTHONIOENCODING:'utf-8'},cleanupProcessGroup:true});
    const outputPath=path.join(output,'payload.lua');
    const stat=await fs.lstat(outputPath);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size<1||stat.size>maxBytes)throw Error('invalid payload file');
    const buffer=await fs.readFile(outputPath);
    const manifest=JSON.parse(await fs.readFile(path.join(output,'manifest.json'),'utf8'));
    if(manifest.payload!=='payload.lua'||!manifest.files?.['payload.lua']||manifest.files['payload.lua'].bytes!==buffer.length)throw Error('invalid fetch manifest');
    return {buffer,status:200,outputPath,manifest,stdout:result.stdout};
  }catch(error){
    const safeCodes=new Set(['ETIMEDOUT','OUTPUT_LIMIT','ENGINE_EXIT']);
    throw Object.assign(new Error('Obscura Fetcher could not recover a payload.'),{code:safeCodes.has(error?.code)?error.code:'OBSCURA_FETCH_FAILED'});
  }
}
module.exports={fetchLoader};
