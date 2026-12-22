import {jwtVerify} from 'jose'
import {PROJECT} from './db.mjs'
const endpoint='https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'
let keys=[],expires=0
async function signingKey({kid,alg}){
 if(alg!=='RS256'||typeof kid!=='string'||!kid||kid.length>128)throw Error('key')
 if(Date.now()>=expires){
  const res=await fetch(endpoint,{redirect:'manual',signal:AbortSignal.timeout(5000)})
  if(!res.ok)throw Error('key server')
  const next=(await res.json()).keys
  if(!Array.isArray(next)||!next.length)throw Error('keyset')
  const ttl=Number((res.headers.get('cache-control')||'').match(/max-age=(\d+)/)?.[1]??0)
  const age=Number(res.headers.get('age')||0)
  expires=Date.now()+1000*Math.max(0,Math.min(900,ttl-age))
  keys=next
 }
 const k=keys.find(v=>v.kid===kid&&v.kty==='RSA'&&v.alg==='RS256'&&v.use==='sig')
 if(!k)throw Error('key not found')
 return crypto.subtle.importKey('jwk',k,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify'])
}
export async function subject(token){
 if(!token||typeof token!=='string'||token.length>16384)throw Error('required')
 const {payload:p}=await jwtVerify(token,signingKey,{algorithms:['RS256'],issuer:'https://securetoken.google.com/'+PROJECT,
   audience:PROJECT,requiredClaims:['sub','exp','iat','auth_time']})
 const now=Math.floor(Date.now()/1000)
 if(p.aud!==PROJECT||typeof p.sub!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(p.sub)||
    !Number.isSafeInteger(p.iat)||p.iat>now||!Number.isSafeInteger(p.auth_time)||p.auth_time>now||
    !Number.isSafeInteger(p.exp)||p.exp<=now||p.exp<=p.iat||p.firebase?.tenant)throw Error('invalid')
 return {...p,uid:p.sub}
}
export async function verifyIdToken(token){
 try{const {uid,email}=await subject(token);return {success:true,uid,email}}
 catch{return {success:false,error:'Invalid or expired token'}}
}
