const appPages=new Set(['/','/signin','/dashboard','/dashboard/edit','/dashboard/edit/design','/dashboard/business-cards/scan','/dashboard/admin'])
const noStore={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Opener-Policy':'unsafe-none','X-TapForge-Origin':'worker'}
const fail=(status)=>new Response(null,{status,headers:noStore})
export function settings(env){
 try{
  const s=JSON.parse(env.FIREBASE_WEB)
  if(s.projectId!=='nfc-profile-card'||s.storageBucket!=='nfc-profile-card.firebasestorage.app'||s.authDomain!=='nfc-profile-card.firebaseapp.com'||
    !/^[1-9][0-9]{5,16}$/.test(s.messagingSenderId)||!/^1:\d+:web:[a-f0-9]+$/.test(s.appId)||
    !s.appId.startsWith('1:'+s.messagingSenderId+':web:')||!/^AIza[a-zA-Z0-9_-]{35}$/.test(s.apiKey))return null
  return {projectId:s.projectId,apiKey:s.apiKey,authDomain:s.authDomain,storageBucket:s.storageBucket,appId:s.appId,messagingSenderId:s.messagingSenderId}
 }catch{return null}
}
import {serveApi} from './server/api.mjs'
import {publicPage} from './server/render.mjs'
function redirect(href,status=307){
 return new Response(null,{status,headers:{...noStore,Location:href,'Referrer-Policy':'no-referrer'}})
}
function legacyImage(url){
 const value=url.searchParams.get('url')
 if(value==='/icon.png'||value==='/apple-icon.png')return redirect(url.origin+value)
 if(!value||!value.startsWith('https://')||value.length>4096)return fail(400)
 try{
  const target=new URL(value)
  if(target.username||target.password||target.port||target.protocol!=='https:')return fail(400)
  const host=target.hostname
  const object=host==='firebasestorage.googleapis.com'&&/^\/v0\/b\/nfc-profile-card\.(?:firebasestorage\.app|appspot\.com)\/o\//.test(target.pathname)
  if(!object&&!/^[a-z0-9-]+\.googleusercontent\.com$/.test(host)&&!['avatars.githubusercontent.com','ui-avatars.com'].includes(host))return fail(400)
  return redirect(target.href)
 }catch{return fail(400)}
}
export default {async fetch(req,env){
 const url=new URL(req.url)
 if(url.origin==='https://tapforge.org'){
  url.hostname='www.tapforge.org'
  return redirect(url.href)
 }
 if(url.origin!=='https://www.tapforge.org')return fail(404)
 const path=url.pathname
 const read=req.method==='GET'||req.method==='HEAD'
 if(path!=='/'&&path.endsWith('/')){
  url.pathname=path.replace(/\/+$/,'')||'/'
  return redirect(url.href,308)
 }
 if(read&&path==='/_next/image')return legacyImage(url)
 if(read&&path==='/favicon.ico')return redirect(url.origin+'/icon.png')
 if(read&&path==='/signup')return redirect(url.origin+'/signin?tab=signup')
 if(read&&path==='/dashboard/business-cards')return redirect(url.origin+'/dashboard/business-cards/scan')
 if(path.startsWith('/p/')&&read)return publicPage(req,env,url,noStore)
 if(path.startsWith('/api/')){
  const result=await serveApi(req,url)
  if(result){
   const out=new Response(req.method==='HEAD'?null:result.body,result)
   for(const [key,value]of Object.entries(noStore))out.headers.set(key,value)
   return out
  }
 }
 if(path==='/_tapforge/firebase.json'){
  if(!read)return fail(405)
  const sdk=settings(env)
  if(!sdk)return fail(503)
  return new Response(req.method==='GET'?JSON.stringify(sdk):null,{headers:{...noStore,'Content-Type':'application/json;charset=utf-8','Cross-Origin-Resource-Policy':'same-origin'}})
 }
 const icon=path==='/icon.png'||path==='/apple-icon.png'
 const staticFile=/^\/_tapforge\/static\/[-a-zA-Z0-9_.]+$/.test(path)
 const html=appPages.has(path)
 if(read&&(icon||staticFile||html)){
  if(html&&!settings(env))return fail(503)
  const asset=new URL(html?'/index.html':path,url.origin)
  const h=new Headers()
  if(!html)for(const k of ['range','if-range','if-none-match','if-modified-since','accept-encoding'])if(req.headers.has(k))h.set(k,req.headers.get(k))
  const result=await env.ASSETS.fetch(new Request(asset.href,{method:req.method,headers:h,redirect:'manual'}))
  if(![200,206,304,416].includes(result.status)){
    if(staticFile)return fail(404)
    return fail(503)
  }
  const resp=new Response(result.body,result)
  for(const [k,v] of Object.entries(noStore))resp.headers.set(k,v)
  if(!html)resp.headers.set('Cache-Control','public, max-age=31536000, immutable, no-transform')
  if(html)resp.headers.set('Vary','RSC, Next-Router-State-Tree, Next-Router-Prefetch, Next-Url')
  return resp
 }
 if(path.startsWith('/_tapforge/'))return fail(404)
 if(path.startsWith('/api/'))return fail(404)
 if(!read&&appPages.has(path))return fail(405)
 return new Response(req.method==='HEAD'?null:'<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>TapForge</title><main><h1>ページが見つかりません</h1><a href="/">TapForge トップへ</a></main></html>',{status:404,headers:{...noStore,'Content-Type':'text/html;charset=utf-8'}})
}}
