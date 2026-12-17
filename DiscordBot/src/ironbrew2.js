'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {runIronBrew2:original}=require('./ironbrew2-axom');
const {runIronBrew2:edition}=require('./ironbrew2-edition');
const {cleanIronBrewSource}=require('./ironbrew2-cleaner');
const root=path.resolve(process.env.TOOLS_ROOT||path.join(__dirname,'../..'));

function reportProgress(options, stage) {
  if (typeof options.onProgress !== 'function') return;
  try { options.onProgress(stage); } catch { /* progress cannot affect reconstruction */ }
}

// Original first; the separate Editon engine handles cases Original rejects.
// The optional cleaner is isolated and never changes an unresolved global.
async function runIronBrew2(inputPath,outputPath,options={}) {
  const started=Date.now();
  const total=Math.max(1,Math.min(options.timeoutMs||150000,180000));
  const originalRun=options.originalRunner||original;
  const editionRun=options.editionRunner||edition;
  let result, engine='original';
  reportProgress(options, 'ironbrew2-original');
  try {
    result=await originalRun(inputPath,outputPath,{...options,timeoutMs:Math.min(total,15000)});
  } catch(error) {
    if(['OUTPUT_LIMIT','INPUT_LIMIT'].includes(error.code)) throw error;
    const remaining=total-(Date.now()-started);
    if(remaining<=0) throw Object.assign(new Error('IronBrew timed out'),{code:'ETIMEDOUT'});
    engine='edition';
    reportProgress(options, 'ironbrew2-edition-fallback');
    result=await editionRun(inputPath,outputPath,{...options,timeoutMs:remaining});
  }
  const left=total-(Date.now()-started);
  if(left>0) {
    reportProgress(options, 'ironbrew2-cleanup');
    try {
      const data=await fs.promises.readFile(outputPath);
      const clean=await (options.cleaner||cleanIronBrewSource)(data,root,{timeoutMs:left,maxOutputBytes:options.maxOutputBytes});
      if(clean?.data&&Buffer.isBuffer(clean.data)) {
        const temp=path.join(options.tmpDir||path.dirname(outputPath),`.ib2-clean-${process.pid}-${require('node:crypto').randomBytes(8).toString('hex')}`);
        try {await fs.promises.writeFile(temp,clean.data,{mode:0o600,flag:'wx'});await fs.promises.rename(temp,outputPath);result.size=clean.data.length;}
        finally {await fs.promises.rm(temp,{force:true}).catch(()=>{});}
      }
    } catch { /* retain the produced source unchanged */ }
  }
  return {...result,engine};
}
module.exports={runIronBrew2};
