import {findPublic,image} from './public.mjs'
import {visible} from './db.mjs'
const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c])
const text=v=>typeof v==='string'?v:''
const color=v=>/^#[0-9a-f]{3,8}$/i.test(text(v))?v:undefined
const opacity=v=>typeof v==='number'&&v>=0&&v<=1?v:undefined
const website=v=>{
 try{const u=new URL(v);return ['http:','https:','tel:','mailto:'].includes(u.protocol)&&!u.username&&!u.password?u.href:''}catch{return ''}
}
function component(c,i){
 if(!visible(c)||c.hidden||c.visible===false||!c.content||!visible(c.content))return null
 const src=c.content
 const view={id:text(c.id)||String(i),type:c.type,order:Number.isFinite(c.order)?c.order:i}
 switch(c.type){
 case 'text':view.content={text:text(src.text)};break
 case 'image':view.content={src:image(src.src),alt:text(src.alt)};break
 case 'link':view.content={url:website(src.url),label:text(src.label)};if(!view.content.url)return null;break
 case 'profile':{
  view.content=Object.fromEntries(['firstName','lastName','phoneticFirstName','phoneticLastName','name','email','phone','cellPhone','company','position','department','address','city','postalCode','bio'].map(k=>[k,text(src[k])]))
  Object.assign(view.content,{website:website(src.website),photoURL:image(src.photoURL),cardBackgroundColor:color(src.cardBackgroundColor),cardBackgroundOpacity:opacity(src.cardBackgroundOpacity)})
  break
 }
 default:return null
 }
 return view
}
function layout(obj){
 if(!Array.isArray(obj?.components))return null
 const components=obj.components.map(component).filter(Boolean)
 let background=null
 const bg=obj.background
 if(bg&&['solid','color','gradient','image'].includes(bg.type)){
  background={type:bg.type,color:color(bg.color),from:color(bg.from),to:color(bg.to),opacity:opacity(bg.opacity)}
  if(bg.type==='image'){
   const src=image(bg.url)
   if(src)background.url=src.replace(/[()'"]/g,v=>encodeURIComponent(v).replace('(','%28').replace(')','%29').replace("'",'%27'))
   else background=null
  }
 }
 return {components,background}
}
const escJSON=d=>JSON.stringify(d).replace(/[<>&\u2028\u2029]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'))
const portrait=(photo)=>photo?'<img src="'+escape(photo)+'" alt="" width="100" height="100" referrerpolicy="no-referrer">':''
function fallback(u,d){
 const para=s=>s?'<p>'+escape(s)+'</p>':''
 function person(x){
  return portrait(x.photoURL)+'<h1>'+escape(x.name||[x.lastName,x.firstName].filter(Boolean).join(' '))+'</h1>'+[x.position,x.company,x.bio,x.phone,x.email,x.address].map(para).join('')+
     (x.website?'<a rel="noopener noreferrer" href="'+escape(x.website)+'">'+escape(x.website)+'</a>':'')
 }
 const content=d?d.components.slice().sort((a,b)=>a.order-b.order).map(({type,content:c})=>{
  if(type==='profile')return person(c)
  if(type==='image')return portrait(c.src)
  if(type==='link')return '<p><a rel="noopener noreferrer" href="'+escape(c.url)+'">'+escape(c.label||c.url)+'</a></p>'
  return para(c.text)
 }).join(''):person(u)
 return '<main style="word-wrap:break-word;max-width:560px;margin:45px auto;padding:20px;font:16px/1.7 system-ui">'+content+
 '<p><a href="/api/vcard?username='+escape(encodeURIComponent(u.username))+'">連絡先を保存</a></p></main>'
}
export async function publicPage(req,env,url,headers){
 const output=(body,status,type='text/html;charset=utf-8')=>new Response(req.method==='HEAD'?null:body,{status,headers:{...headers,'Content-Type':type,'Referrer-Policy':'no-referrer','X-Robots-Tag':status===200?'all':'noindex'}})
 const missing=()=>output('<!doctype html><html lang="ja"><meta charset="utf-8"><title>Profile Not Found</title><h1>プロフィールが見つかりません</h1><a href="/">TapForge</a></html>',404)
 let slug
 try{slug=decodeURIComponent(url.pathname.slice(3))}catch{return missing()}
 if(!slug||slug.includes('/'))return missing()
 try{
  const profile=await findPublic(slug,true)
  if(!profile)return missing()
  if(profile.redirect){
   const u=new URL('/p/'+encodeURIComponent(profile.redirect),url.origin)
   return new Response(null,{status:307,headers:{...headers,Location:u.href}})
  }
  const page=await env.ASSETS.fetch(new Request(new URL('/index.html',url.origin)))
  if(!page.ok)throw Error('template')
  const {user}=profile
  const design=layout(profile.design)
  // Do not serialize backing user fields unused by a custom design.
  const data=design?{user:{username:user.username,photoURL:user.photoURL},design}:{user,design}
  const desc=escape(user.bio||[user.name,user.company,user.position].filter(Boolean).join(' | '))
  const title=escape(user.name||user.username)
  const canonical=escape(url.origin+'/p/'+encodeURIComponent(user.username))
  const meta='<title>'+title+' - TapForge</title><meta name="description" content="'+desc+'">'+
    '<link rel="canonical" href="'+canonical+'"><meta property="og:type" content="profile"><meta property="og:title" content="'+title+'">'+
    '<meta property="og:url" content="'+canonical+'"><meta property="og:description" content="'+desc+'">'+
    (user.photoURL?.startsWith('https://')?'<meta property="og:image" content="'+escape(user.photoURL)+'">':'')
  const template=await page.text()
  if(!template.includes('<div id="root">')||!template.includes('<title>TapForge</title>'))throw Error('template unavailable')
  const html=template.replace('<meta name="description" content="Digital Profile Card Solution">','').replace('<title>TapForge</title>',()=>meta)
    .replace(/<div id="opening"[^>]*>TapForge<\/div>/,()=>fallback(user,design))
    .replace('</head>',()=>'<script type="application/json" id="published-profile">'+escJSON(data)+'</script></head>')
  return output(html,200)
 }catch{return output('プロフィールを読み込めませんでした。',503,'text/plain;charset=utf-8')}
}
