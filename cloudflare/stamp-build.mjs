import {writeFile,appendFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {BUILD_STAMP,CI_WORKFLOW_ID,distTreeHash,scanDist,verifiedDist} from './artifact-files.mjs';
import {REPOSITORY,REPOSITORY_ID} from './candidate.mjs';

export async function stampBuild({directory='dist',env=process.env}={}){
  if(env.GITHUB_REPOSITORY!==REPOSITORY || !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA||'')
    || !/^[1-9][0-9]{0,19}$/.test(env.GITHUB_RUN_ID||'')
    || !/^[1-9][0-9]{0,5}$/.test(env.GITHUB_RUN_ATTEMPT||''))throw new Error('BUILD_STAMP_CONTEXT');
  const stamp={schema:1,repository:REPOSITORY,repository_id:REPOSITORY_ID,workflow_id:CI_WORKFLOW_ID,
    release:env.GITHUB_SHA,run_id:env.GITHUB_RUN_ID,run_attempt:Number(env.GITHUB_RUN_ATTEMPT),
    tree_sha256:distTreeHash(await scanDist(directory))};
  await writeFile(resolve(directory,BUILD_STAMP),JSON.stringify(stamp)+'\n',{flag:'wx',mode:0o600});
  return stamp;
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    if(process.argv[2]==='verify'){
      const result=await verifiedDist({runId:process.env.SOURCE_CI_RUN_ID,attempt:Number(process.env.SOURCE_CI_RUN_ATTEMPT),
        sha:process.env.RELEASE_SHA,token:process.env.GH_TOKEN,destination:resolve('dist')});
      if(process.env.GITHUB_OUTPUT)await appendFile(process.env.GITHUB_OUTPUT,
        'artifact_id='+result.artifact_id+'\nartifact_digest='+result.artifact_digest+'\ntree_sha256='+result.tree_sha256+'\n');
      console.log(JSON.stringify(result));
    }else if(process.argv.length===2)console.log(JSON.stringify(await stampBuild()));
    else throw new Error('BUILD_STAMP_OPERATION');
  }catch(error){
    console.error(/^[A-Z_]+$/.test(error?.message||'')?error.message:'BUILD_ARTIFACT_FAILED');process.exitCode=1;
  }
}
