// Minimal Firestore v1 adapter. This module receives a Worker binding, never a caller-supplied URL or credentials.
export const PROJECT='nfc-profile-card'
const root='projects/'+PROJECT+'/databases/(default)/documents'
const base='https://firestore.googleapis.com/v1/'+root
const timestamp=Symbol('commit timestamp'),union=Symbol('array union')
export const FieldValue={serverTimestamp:()=>timestamp,arrayUnion:(...items)=>({[union]:items})}
const uid=/^[A-Za-z0-9_-]{1,128}$/
const pathPart=(x)=>typeof x==='string'&&x.length>0&&x.length<=150&&!/[\/\\\x00-\x1F\x7F]/.test(x)&&!/^(\.{1,2}|__.*__)$/.test(x)
const knownRoot=['users','usernames','usernameAliases']
const safe=(ok)=>{if(!ok)throw Error('invalid document operation')}
export function decode(v) {
 if('nullValue'in v)return null
 if('stringValue'in v)return v.stringValue
 if('booleanValue'in v)return v.booleanValue
 if('integerValue'in v){const n=Number(v.integerValue);safe(Number.isSafeInteger(n));return n}
 if('doubleValue'in v)return v.doubleValue
 if('timestampValue'in v)return new Date(v.timestampValue)
 if('mapValue'in v)return unpack(v.mapValue.fields)
 if('arrayValue'in v)return (v.arrayValue.values||[]).map(decode)
 throw Error('unsupported record')
}
function unpack(fields={}){return Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,decode(v)]))}
function pack(o){return Object.fromEntries(Object.entries(o).map(([k,v])=>[k,encode(v)]))}
export function encode(v){
 if(v===null)return {nullValue:null}
 if(typeof v==='string')return {stringValue:v}
 if(typeof v==='boolean')return {booleanValue:v}
 if(Number.isSafeInteger(v))return {integerValue:String(v)}
 if(Number.isFinite(v))return {doubleValue:v}
 if(v instanceof Date)return {timestampValue:v.toISOString()}
 if(Array.isArray(v))return {arrayValue:{values:v.map(encode)}}
 if(v&&Object.getPrototypeOf(v)===Object.prototype)return {mapValue:{fields:pack(v)}}
 throw Error('unsupported field')
}
export const projection=['name','username','bio','company','position','email','phone','website','address','photoURL','links','isPublic','isPublished','public','visibility','published','isPrivate','isDeleted','disabled']
export const visibility=['isPublic','isPublished','public','visibility','published','isPrivate','isDeleted','disabled']
export function visible(d){return !!d&&d.isPublic!==false&&d.isPublished!==false&&d.public!==false&&d.published!==false&&d.visibility!=='private'&&d.visibility!=='hidden'&&d.isPrivate!==true&&d.disabled!==true&&d.isDeleted!==true}
const ownerFields=['uid','plan','promoCode','username','usernameConfirmed','previousUsernames','email','displayName','name','analytics']
function field(name){
 const parts=name.split('.')
 safe(parts.length===1?/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(name):/^analytics\.(totalViews|lastViewedAt|recentViews|dailyViews\.\d{4}-\d{2}-\d{2})$/.test(name))
 return parts.map(k=>k.includes('-')?String.fromCharCode(96)+k+String.fromCharCode(96):k).join('.')
}
function write(kind,ref,data,options){
 const name=root+ref.path
 safe(/^\/(?:users|usernames|usernameAliases)\/[^/]+(?:\/profile\/data)?$/.test(ref.path))
 if(kind==='delete'){safe(!ref.path.startsWith('/users/'));return {delete:name}}
 const out={},transforms=[],paths=[]
 for(const [k,v] of Object.entries(data)){
  const fieldPath=field(k)
  if(v===timestamp)transforms.push({fieldPath,setToServerValue:'REQUEST_TIME'})
  else if(v?.[union])transforms.push({fieldPath,appendMissingElements:{values:v[union].map(encode)}})
  else {
   paths.push(fieldPath)
   if(k.includes('.')){
    const chain=k.split('.'),key=chain.pop()
    let part=out
    for(const c of chain)part=part[c]??={}
    part[key]=v
   }else out[k]=v
  }
 }
 const w={update:{name,fields:pack(out)}}
 if(kind==='update'||options?.merge)w.updateMask={fieldPaths:paths}
 if(kind==='update')w.currentDocument={exists:true}
 if(transforms.length)w.updateTransforms=transforms
 return w
}
export function database(transport){
 async function call(suffix,body){
  safe(typeof transport?.fetch==='function'&&[':batchGet',':runQuery',':beginTransaction',':rollback',':commit'].includes(suffix))
  const r=await transport.fetch(new Request(base+suffix,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),redirect:'manual',signal:AbortSignal.timeout(8500)}))
  if(!r.ok){
   const err=await r.json().catch(()=>null)
   throw Error(r.status===409&&err?.error?.status==='ABORTED'?'aborted':'firestore')
  }
  return r.json()
 }
 function collection(name,parent=''){
  safe(parent?(/^\/users\/[a-zA-Z0-9_-]+$/.test(parent)&&name==='profile'):knownRoot.includes(name))
  const prefix=parent+'/'+name
  function doc(id){
   safe(pathPart(id)&&(name!=='users'||uid.test(id))&&(name!=='profile'||id==='data'))
   const path=prefix+'/'+id
   const ref={id,path,collection:n=>collection(n,path),get:mask=>get(ref,undefined,mask),
    set:(data,opts)=>commit([write('set',ref,data,opts)])}
   return ref
  }
  function where(k,op,value){
   safe(name==='users'&&k==='username'&&op==='=='&&pathPart(value))
   const q={value,limit:n=>{safe(n===1);return q},get:mask=>query(value,undefined,mask)}
   return q
  }
  return {doc,where}
 }
 function snap(ref,data){return {id:ref.id,ref,exists:!!data,data:()=>data}}
 async function batch(refs,transaction,mask){
  safe(refs.length>0&&refs.length<=400)
  const documents=refs.map(ref=>root+ref.path)
  const rows=await call(':batchGet',{documents,transaction,mask:mask?{fieldPaths:mask}:undefined})
  const map=new Map()
  for(const row of rows){
   const name=row.found?.name??row.missing
   safe(documents.includes(name)&&!map.has(name))
   map.set(name,row.found?unpack(row.found.fields):undefined)
  }
  safe(map.size===refs.length)
  return refs.map((ref,i)=>{
   const data=map.get(documents[i])
   if(/^\/users\/[^/]+$/.test(ref.path)&&data?.uid!==undefined)safe(data.uid===ref.id)
   return snap(ref,data)
  })
 }
 async function get(ref,transaction,mask){
  if(ref.value!==undefined)return query(ref.value,transaction,mask)
  const fields=mask??(/^\/users\/[^/]+$/.test(ref.path)?ownerFields:undefined)
  return (await batch([ref],transaction,fields))[0]
 }
 async function query(value,transaction,mask=['username']){
  const structuredQuery={from:[{collectionId:'users'}],where:{fieldFilter:{field:{fieldPath:'username'},op:'EQUAL',value:encode(value)}},limit:1,select:{fields:mask.map(fieldPath=>({fieldPath}))}}
  const rows=await call(':runQuery',{structuredQuery,transaction})
  const docs=rows.filter(r=>r.document).map(({document:d})=>{
   safe(d.name.startsWith(root+'/users/'))
   const ref=collection('users').doc(d.name.slice((root+'/users/').length))
   return snap(ref,unpack(d.fields))
  })
  safe(docs.length<=1)
  return {docs,size:docs.length,empty:docs.length===0}
 }
 async function commit(writes,transaction){
  const result=await call(':commit',{writes,transaction})
  safe(result.commitTime&&result.writeResults?.length===writes.length)
 }
 async function runTransaction(fn){
  let retryTransaction
  for(let i=0;i<5;i++){
   const {transaction}=await call(':beginTransaction',{options:{readWrite:{retryTransaction}}})
   safe(typeof transaction==='string'&&transaction.length>0)
   const writes=[],observed=new Map()
   const tx={get:async ref=>{
     safe(!writes.length)
     const doc=await get(ref,transaction)
     if(ref.path)observed.set(ref.path,doc)
     return doc
   },
    set:(ref,data,opts)=>writes.push(write('set',ref,data,opts)),
    update:(ref,data)=>writes.push(write('update',ref,data)),
    delete:ref=>writes.push(write('delete',ref))}
   try{
    const r=await fn(tx)
    if(writes.length){
     const subjects=[...observed.keys()].filter(path=>/^\/users\/[^/]+$/.test(path))
     safe(subjects.length===1)
     const owner=subjects[0].split('/')[2]
     const before=observed.get(subjects[0]).data()
     const targets=writes.map(w=>(w.delete||w.update.name).slice(root.length))
     for(const [i,path]of targets.entries()){
      const fields=writes[i].update?.fields
      if(fields?.uid)safe(fields.uid.stringValue===owner)
      if(path.startsWith('/users/')){
       safe(path===subjects[0]||path===subjects[0]+'/profile/data')
       // Refuse a stale non-rename that could otherwise overwrite a concurrent reservation.
       if(fields?.username&&before?.username&&before.username!==fields.username.stringValue&&
          !targets.includes('/usernames/'+fields.username.stringValue.toLowerCase()))throw Error('USERNAME_TAKEN')
       continue
      }
      const [,col,id]=path.split('/')
      const current=observed.get(path)??await get(collection(col).doc(id),transaction)
      if(current.exists&&current.data()?.uid!==owner)throw Error('USERNAME_TAKEN')
      if(col==='usernames'&&fields){
       const found=await query(id,transaction)
       if(found.docs.some(s=>s.id!==owner))throw Error('USERNAME_TAKEN')
      }
     }
    }
    if(writes.length)await commit(writes,transaction)
    else await call(':rollback',{transaction})
    return r
   }catch(e){
    await call(':rollback',{transaction}).catch(()=>{})
    if(e.message!=='aborted'||i===4)throw e
    retryTransaction=transaction
    const delay=Math.ceil((0.5+Math.random())*Math.min(1600,300*2**i))
    await new Promise(resolve=>setTimeout(resolve,delay))
   }
  }
 }
 return {collection,runTransaction,getAll:(...refs)=>batch(refs),get}
}
