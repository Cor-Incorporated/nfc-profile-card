import {bindings,defineConfig} from 'cf/config'
import * as entrypoint from './entry.mjs' with {type:'cf-worker'}
const number=process.env.TAPFORGE_PROJECT_NUMBER
if(!number || !/^[1-9][0-9]{5,16}$/.test(number))throw Error('Production project number required')
export default defineConfig({worker:{
 name:"tapforge-production",entrypoint,compatibilityDate:"2026-12-08",
 compatibilityFlags:['nodejs_compat'],
 env:{ASSETS:bindings.assets(),FIREBASE_WEB:{type:"secret"},GEMINI_API_KEY:{type:"secret"},
  FIRESTORE:bindings.federatedCredential({
    provider:'gcp',workloadIdentityProvider:'projects/'+number+'/locations/global/workloadIdentityPools/tapforge-production/providers/cloudflare-deployed',
    scopes:['https://www.googleapis.com/auth/datastore']
  })},
 workersDev:false,previewUrls:false,assets:{runWorkerFirst:true,htmlHandling:"none",notFoundHandling:"none"}
}})
