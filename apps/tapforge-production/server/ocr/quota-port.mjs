import {contactOf} from './contact.mjs';
import {scanPayload} from './media.mjs';
import {seal,recover} from './replay.mjs';
import {PLAN_LIMITS} from '@/lib/constants/plans';

const fail = (status,error) => ({status,body:{success:false,error}});
const ok = body => ({status:200,body});
const full = fail(429,'quotaExceeded'), busy = fail(409,'scanInProgress');
const conflict = fail(409,'requestConflict'), failed = fail(500,'Failed to process business card');
const invalid = fail(400,'invalid'), forbidden = fail(403,'forbidden');
const valid = v => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(v);
const hash = async value => Array.from(new Uint8Array(await crypto.subtle.digest(
  'SHA-256',new TextEncoder().encode(value)))).map(v=>v.toString(16).padStart(2,'0')).join('');
export async function allowScan(db,client) {
  if (typeof client!=='string'||!client||client.length>64||!/^[0-9a-f.:]+$/i.test(client))return false;
  const now=Date.now();
  const key=await hash('scan:'+client);
  const ref=db.collection('scanRate').doc(key);
  return db.runTransaction(async tx=>{
    const v=(await tx.get(ref)).data();
    const current=v&&v.resetAt>now;
    if(current&&(!Number.isSafeInteger(v.count)||v.count>=5))return false;
    tx.set(ref,{count:current?v.count+1:1,resetAt:current?v.resetAt:now+60000});
    return true;
  });
}
// The quota is consumed by a saved card only. An active lease is not a charge.
// Never call a model from a retryable transaction or release an unknown outcome.
export function quotaPort({db,uid,monthStart,serverTimestamp,infer,timeoutMs=28000}){
 if(!valid(uid))throw Error('subject');
 const user=db.collection('users').doc(uid),cards=user.collection('businessCards');
 const state=user.collection('scanControl').doc('state');
 return async function handle({uid:subject,key,intent,payload,method},action){
  if(subject!==uid)return forbidden;
  if(!['scan','saved'].includes(action))return fail(405,'method');
  const save=action==='saved';
  if((save&&method==='GET')||(!save&&method==='POST'&&intent==='latest')){
    try{return await db.runTransaction(async tx=>{
      const control=(await tx.get(state)).data()??{};
      if(!save)return ok({key:control.latest});
      if(!valid(control.lastSaved))return fail(404,'missing');
      const card=(await tx.get(cards.doc(control.lastSaved))).data();
      if(!card)return fail(404,'missing');
      if(card.userId!==uid)return forbidden;
      return ok({docId:control.lastSaved,contactInfo:contactOf(card.contactInfo)});
    })}catch{return failed}
  }
  if(method!=='POST')return fail(405,'method');
  const id=save?payload?.key:key;
  if(!valid(id)||(!save&&intent!=null&&intent!=='retry'))return invalid;
  let contact,source,digest,contactDigest;
  if(save){
    const {key:_,...rest}=payload;
    try{contact=contactOf(rest)}catch{return invalid}
    if(!contact.firstName.trim()&&!contact.lastName.trim())return invalid;
    contactDigest=await hash(JSON.stringify(contact));
  }else{
    source=scanPayload(payload);
    if(!source||Object.keys(payload).some(k=>!['image','mimeType'].includes(k)))return invalid;
    digest=await hash(source.mimeType+':'+source.image);
  }
  const receipt=user.collection('scanReceipts').doc(id);
  const owner=crypto.randomUUID(),card=save?cards.doc():null;
  try{
   const decision=await db.runTransaction(async tx=>{
    const control=(await tx.get(state)).data()??{};
    const prior=(await tx.get(receipt)).data();
    const profile=(await tx.get(user)).data();
    // Authentication and plan are authoritative. New accounts may not have confirmed a public URL yet.
    if(profile?.uid!==uid||profile.disabled===true)return forbidden;
    if(save){
     if(!prior?.result?.success)return conflict;
     if(prior.docId)return prior.contactDigest===contactDigest?
       ok({success:true,docId:prior.docId}):conflict;
    }else{
     if(prior){
      if(prior.digest!==digest)return conflict;
      if(!prior.result?.success)return {status:prior.status,body:prior.result};
      if(prior.docId)return fail(409,'alreadySaved');
      if(control.latest!==id||!control.replay)return fail(409,'scanExpired');
      return {replay:control.replay};
     }
     if(control.active?.key===id)return control.active.digest===digest?busy:conflict;
     if(intent==='retry')return fail(409,'scanExpired');
     if(typeof infer!=='function')return fail(503,'unconfigured');
    }
    const plan=profile.plan??'free';
    if(plan!=='free'&&plan!=='pro')return failed;
    const limit=PLAN_LIMITS[plan].scansPerMonth;
    const used=(await tx.get(cards.where('scannedAt','>=',monthStart()))).size;
    if(!Number.isSafeInteger(used)||used<0)return failed;
    if(used>=limit)return full;
    if(save){
     tx.create(card,{contactInfo:contact,scannedAt:serverTimestamp(),userId:uid});
     tx.update(receipt,{docId:card.id,contactDigest});
     tx.set(state,{...control,lastSaved:card.id,...(control.latest===id?{replay:null}:{})});
     return ok({success:true,docId:card.id});
    }
    if(control.active)return used+1>=limit?full:busy;
    tx.set(state,{...control,latest:id,replay:null,active:{key:id,owner,digest,startedAt:Date.now()}});
    return {accepted:true};
   });
   if(decision.replay)return ok(await recover(uid,id,source,decision.replay));
   if(!decision.accepted)return decision;
   let timer;
   try{
    const outcome=await Promise.race([infer(source),new Promise((_,reject)=>{
     timer=setTimeout(()=>reject(Error('pending')),timeoutMs);
    })]);
    let result;
    if(outcome?.success===true)result=ok(outcome);
    else if(outcome?.rejected===true)result=outcome.status===429?fail(429,'rateLimited'):failed;
    else return busy;
    const replay=result.body.success?await seal(uid,id,source,result.body):null;
    return await db.runTransaction(async tx=>{
     const control=(await tx.get(state)).data();
     if(control?.active?.owner!==owner||control.active.key!==id)return conflict;
     tx.create(receipt,{digest,status:result.status,result:result.body.success?{success:true}:result.body,receivedAt:serverTimestamp()});
     tx.set(state,{...control,active:null,replay});
     return result;
    });
   }catch{return busy}finally{clearTimeout(timer)}
  }catch{return failed}
 };
}
