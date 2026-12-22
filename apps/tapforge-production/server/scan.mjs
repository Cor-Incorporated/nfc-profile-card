import {env} from 'cloudflare:workers'
import {verifyIdToken} from './auth.mjs'
import {PROJECT} from './db.mjs'
import {geminiProvider} from './ocr/hydrogen.mjs'
import {allowScan,quotaPort} from './ocr/quota-port.mjs'
import {firestorePort,serverTimestamp} from './ocr/firestore-port.mjs'
import {ERROR_MESSAGES} from '@/lib/constants/error-messages'
const fail=(status,error)=>Response.json({success:false,error},{status})
const monthStart=()=>{const now=new Date();return new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),1))}
const limit=10*1024*1024
export async function scan(req,save){
 if(req.method!=='POST'&&!(save&&req.method==='GET'))return fail(405,'Method not allowed')
 if(Number(req.headers.get('Content-Length')||0)>limit)return fail(413,'リクエストサイズが大きすぎます。10MB以下の画像をご利用ください。')
 const auth=req.headers.get('authorization')
 if(!auth||!auth.startsWith('Bearer '))return fail(401,ERROR_MESSAGES.AUTH_REQUIRED)
 const verified=await verifyIdToken(auth.slice(7))
 if(!verified.success)return fail(401,ERROR_MESSAGES.AUTH_INVALID_TOKEN)
 const uid=verified.uid
 let payload={}
 if(req.method==='POST'){
  if(!/^application\/json(?:;|$)/i.test(req.headers.get('Content-Type')||''))return fail(400,'invalid')
  try{
   const body=await req.arrayBuffer()
   if(body.byteLength>(save?128*1024:limit))return fail(413,'invalid')
   payload=JSON.parse(new TextDecoder().decode(body))
  }catch{return fail(400,'invalid')}
  if(!payload||Array.isArray(payload)||typeof payload!=='object')return fail(400,'invalid')
 }
 const intent=req.headers.get('X-Scan-Intent')
 const key=req.headers.get('Idempotency-Key')??(intent?null:crypto.randomUUID())
 if(!save&&intent!=='latest'&&(!payload.image||!payload.mimeType))return fail(400,ERROR_MESSAGES.IMAGE_REQUIRED)
 try{
  const db=firestorePort(PROJECT,env.FIRESTORE)
  const infer=geminiProvider(env)
  if(!save&&intent!=='latest'){
   if(!infer)return fail(503,'unavailable')
   if(!await allowScan(db,req.headers.get('CF-Connecting-IP')))return fail(429,'rateLimited')
  }
  const handle=quotaPort({db,uid,monthStart,serverTimestamp,infer})
  const result=await handle({uid,key,intent,method:req.method,payload},save?'saved':'scan')
  const headers={}
  if(!save&&key&&result.status===200)headers['Idempotency-Key']=key
  return Response.json(result.body,{status:result.status,headers})
 }catch{return fail(503,ERROR_MESSAGES.IMAGE_PROCESSING_FAILED)}
}
