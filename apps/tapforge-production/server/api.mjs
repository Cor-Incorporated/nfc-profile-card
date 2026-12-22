import * as aliases from '@/app/api/users/me/username-aliases/route'
import * as cards from './vcard.ts'
import {PATCH as saveProfile} from '@/app/api/users/me/profile/route'
import {POST as rotate} from '@/app/api/users/me/rotate-username/route'
import {POST as analytics} from '@/app/api/analytics/track/route'
import {POST as promo} from '@/app/api/promo-code/route'
import {verifyAdminRequest} from '../bridge/permissions.mjs'
import {scan} from './scan.mjs'
const error=(code,reason)=>Response.json({error:reason},{status:code})
const routes={
 '/api/users/me/username-aliases':{GET:aliases.GET,PATCH:aliases.PATCH},
 '/api/users/me/profile':{PATCH:saveProfile},
 '/api/users/me/rotate-username':{POST:rotate},
 '/api/analytics/track':{POST:analytics},
 '/api/promo-code':{POST:promo},
 '/api/vcard':{GET:cards.GET,POST:cards.POST}
}
export async function serveApi(req,url){
 const path=url.pathname
 if(path==='/api/debug-firestore')return error(404,'Not found')
 if(path==='/api/business-card/scan'||path==='/api/business-card/saved')return scan(req,path.endsWith('/saved'))
 if(/^\/api\/admin\/users\/[^/]+(?:\/rotate-username)?$/.test(path)){
  if(req.method!==(path.endsWith('/rotate-username')?'POST':'GET'))return error(405,'Method not allowed')
  const auth=await verifyAdminRequest(req)
  return error(auth.status,auth.error)
 }
 const handlers=routes[path]
 if(!handlers)return null
 const method=req.method==='HEAD'?'GET':req.method
 if(!Object.hasOwn(handlers,method))return error(405,'Method not allowed')
 const headers=new Headers(req.headers)
 const ip=headers.get('cf-connecting-ip')||'unknown'
 headers.set('x-forwarded-for',ip)
 headers.delete('x-real-ip')
 headers.delete('x-vercel-forwarded-for')
 const length=Number(headers.get('content-length')||0)
 if(!Number.isSafeInteger(length)||length<0||length>2*1024*1024)return error(413,'Too large')
 try{
  const request=new Request(req,{headers})
  return await handlers[method](request)
 }catch{return error(503,'Request unavailable')}
}
