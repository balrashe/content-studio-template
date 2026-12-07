import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
const config=JSON.parse(readFileSync('wrangler.jsonc','utf8'));
if(config.vars?.APP_ENV!=='production'||!config.vars.ACCESS_AUD?.trim()||!config.vars.ACCESS_TEAM_DOMAIN||!config.vars.OWNER_EMAIL)throw new Error('Deployment blocked: configure and verify the owner-only Cloudflare Access application first.');
if(config.preview_urls!==false||config.assets?.run_worker_first!==true)throw new Error('Deployment blocked: preview URLs must be disabled and asset requests must pass authentication.');
for(const path of ['.env.local','.dev.vars']){
 if(execFileSync('git',['ls-files','--',path],{encoding:'utf8'}).trim())throw new Error(path+' must remain untracked');
 execFileSync('git',['check-ignore','--',path],{stdio:'ignore'});
}
console.log('Production configuration and secret-file exclusions verified. Confirm the live Access policy separately before publishing.');
