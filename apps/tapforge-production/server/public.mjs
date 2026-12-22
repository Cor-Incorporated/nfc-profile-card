import {projection,visible,visibility} from './db.mjs'
import {adminDb as db} from '../bridge/admin.mjs'
const fieldList=[...projection,'usernameConfirmed','mobile','avatarUrl','image']
const slug=x=>typeof x==='string'&&x.length<=150&&x.trim().length>0&&!/[\u0000-\u001F\u007F\/\\?#]/.test(x)&&!/^(\.{1,2}|__.*__)$/.test(x)
const byId=v=>typeof v==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(v)
const str=v=>typeof v==='string'?v:''
const secureUrl=v=>{
 if(typeof v!=='string'||v.length>4096||/[\s\\\x00-\x1F]/.test(v))return ''
 try{const u=new URL(v);return u.protocol==='https:'&&!u.username&&!u.password?v:''}catch{return ''}
}
export function image(v){
 if(typeof v==='string'&&v.length<=1400000&&/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/i.test(v))return v
 return secureUrl(v)
}
const url=v=>secureUrl(v)||(typeof v==='string'&&/^http:\/\/[^/\\\s]+(?:\/[^\s\\]*)?$/.test(v)?v:'')
const text=(o,keys)=>Object.fromEntries(keys.map(k=>[k,str(o?.[k])]))
function expose(d,key){
 const view=text(d,['name','bio','company','position','email','phone','address','mobile'])
 view.username=slug(d.username)?d.username:key
 view.website=url(d.website)
 view.photoURL=image(d.photoURL||d.avatarUrl||d.image)
 view.links=Array.isArray(d.links)?d.links.filter(v=>v&&visible(v)&&url(v.url)).map(v=>({...text(v,['id','title','service']),url:url(v.url)})):[]
 return view
}
// Match the existing public routes, with masked reads and the same privacy decision for HTML and vCard.
// A stale/withdrawn route is terminal: no retry using a client credential or an unmasked document.
export async function findPublic(key,withDesign=false){
 if(!slug(key))return null
 const lower=key.trim().toLowerCase()
 const users=db.collection('users')
 const reservation=await db.collection('usernames').doc(lower).get(['uid','status',...visibility])
 const byUid=async id=>byId(id)?users.doc(id).get(fieldList):null
 const byUsername=async n=>(await users.where('username','==',n).limit(1).get(fieldList)).docs[0]
 let doc,redirect=false
 if(reservation.exists){
  const reserved=reservation.data()
  if(!visible(reserved)||reserved.status==='disabled')return null
  doc=await byUid(reserved.uid)
  if(!doc?.exists||str(doc.data()?.username).toLowerCase()!==lower)return null
 }else{
  doc=await byUsername(lower)
  if(!doc&&key!==lower)doc=await byUsername(key)
  if(!doc){
   const alias=await db.collection('usernameAliases').doc(lower).get(['uid','status','targetUsername',...visibility])
   if(alias.exists){
    const info=alias.data()
    if(!visible(info)||info.status!=='redirect')return null
    doc=await byUid(info.uid)
    if(!doc?.exists||!slug(doc.data()?.username)||doc.data().username.toLowerCase()===lower)return null
    redirect=true
   }else if(key.startsWith('u_'))doc=await byUid(key.slice(2))
  }
 }
 if(!doc?.exists)return null
 const d=doc.data()
 if(!visible(d)||d.usernameConfirmed===false)return null
 const user=expose(d,key)
 const detail=await doc.ref.collection('profile').doc('data').get(withDesign?['components','background',...visibility]:visibility)
 if(detail.exists&&!visible(detail.data()))return null
 return {user,redirect:redirect?user.username:null,design:withDesign?detail.data():null}
}
