// Narrow Firestore REST subset for the private service. The transport is a
// project-specific service binding. No browser token grants server authority.
const segment = /^[a-zA-Z0-9_-]{1,160}$/;
const timestamp = Symbol('commit timestamp');
export const serverTimestamp = () => timestamp;
function check(value) { if (!value) throw Error('invalid Firestore response'); }
function fromFields(fields = {}) {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decode(value)]));
}
function decode(v) {
  if ('nullValue' in v) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) {
    const n = Number(v.integerValue);
    check(Number.isSafeInteger(n));
    return n;
  }
  if ('doubleValue' in v) return v.doubleValue;
  if ('timestampValue' in v) return new Date(v.timestampValue);
  if ('mapValue' in v) return fromFields(v.mapValue.fields);
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(decode);
  throw Error('unsupported field');
}
function fields(data) {
  return Object.fromEntries(Object.entries(data).map(([k, v]) => [k, encode(v)]));
}
function encode(value) {
  if (value === null) return {nullValue: null};
  if (typeof value === 'boolean') return {booleanValue: value};
  if (typeof value === 'string') return {stringValue: value};
  if (Number.isSafeInteger(value)) return {integerValue:String(value)};
  if (value instanceof Date) return {timestampValue:value.toISOString()};
  if (Array.isArray(value)) return {arrayValue:{values:value.map(encode)}};
  if (value && Object.getPrototypeOf(value) === Object.prototype) return {mapValue:{fields:fields(value)}};
  throw Error('invalid field');
}
export function firestorePort(project, transport) {
  check(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project) && typeof transport?.fetch === 'function');
  const root = 'projects/' + project + '/databases/(default)/documents';
  const url = 'https://firestore.googleapis.com/v1/' + root;
  const rpc = async (suffix, payload, signal) => {
    const res = await transport.fetch(new Request(url + suffix, {
      method:'POST', headers:{'Content-Type':'application/json'}, redirect:'manual',
      body:JSON.stringify(payload), signal:signal || AbortSignal.timeout(4500)
    }));
    if (!res.ok) {
      const retry = res.status === 409 && (await res.json().catch(()=>null))?.error?.status === 'ABORTED';
      throw new Error(retry ? 'aborted' : 'firestore');
    }
    return res.json();
  };
  function collection(name, parent='') {
    check(segment.test(name));
    const base = parent + '/' + name;
    return {
      doc(id=crypto.randomUUID()) {
        check(typeof id === 'string' && segment.test(id));
        const path = base + '/' + id;
        return {id, path, collection:child=>collection(child,path)};
      },
      where(field, op, date) {
        check(name === 'businessCards' && /^\/users\/[a-zA-Z0-9_-]+$/.test(parent) &&
          field === 'scannedAt' && op === '>=' && date instanceof Date);
        return {parent, since:date};
      }
    };
  }
  async function read(ref,transaction,signal) {
    const name = root + ref.path;
    const mask = /^\/users\/[^/]+$/.test(ref.path) ?
      {fieldPaths:['uid','plan','disabled']} : undefined;
    const rows = await rpc(':batchGet',{documents:[name], transaction,mask},signal);
    check(Array.isArray(rows) && rows.length === 1);
    const row = rows[0];
    if (row.missing === name) return {exists:false,data:()=>undefined};
    check(row.found?.name === name && row.found.updateTime);
    const data = fromFields(row.found.fields);
    return {exists:true,data:()=>data,updateTime:row.found.updateTime};
  }
  async function runTransaction(fn) {
    let retryTransaction;
    for (let i=0; i<5; i++) {
      const {transaction} = await rpc(':beginTransaction',{options:{readWrite:{retryTransaction}}});
      check(typeof transaction === 'string' && transaction.length > 0);
      const writes = [];
      const write = (kind, ref, data) => {
        const ordinary = {}, transforms=[];
        for (const [key, value] of Object.entries(data)) {
          check(segment.test(key));
          if (value === timestamp) transforms.push({fieldPath:key,setToServerValue:'REQUEST_TIME'});
          else ordinary[key] = value;
        }
        const write = {update:{name:root+ref.path, fields:fields(ordinary)}};
        if (kind==='create') write.currentDocument={exists:false};
        if (kind==='update') {
          write.currentDocument={exists:true};
          write.updateMask={fieldPaths:Object.keys(ordinary)};
        }
        if (transforms.length) write.updateTransforms=transforms;
        writes.push(write);
      };
      const tx = {
        async get(ref) {
          check(!writes.length);
          if (!ref.since) return read(ref, transaction);
          const rows = await rpc(ref.parent + ':runAggregationQuery',{
            structuredAggregationQuery:{
              structuredQuery:{from:[{collectionId:'businessCards'}],
                where:{fieldFilter:{field:{fieldPath:'scannedAt'},op:'GREATER_THAN_OR_EQUAL',value:encode(ref.since)}}},
              aggregations:[{alias:'used',count:{}}]},
            transaction});
          const values=rows.filter(r=>r.result);
          check(values.length===1);
          const size=decode(values[0].result.aggregateFields.used);
          check(Number.isSafeInteger(size)&&size>=0);
          return {size};
        },
        create:(ref,data)=>write('create',ref,data),
        update:(ref,data)=>write('update',ref,data),
        set:(ref,data)=>write('set',ref,data)
      };
      try {
        const value=await fn(tx);
        if (!writes.length) {
          await rpc(':rollback',{transaction});
          return value;
        }
        const result=await rpc(':commit',{writes,transaction});
        check(result.commitTime && (result.writeResults||[]).length===writes.length);
        return value;
      } catch(e) {
        await rpc(':rollback',{transaction}).catch(()=>{});
        if (e.message!=='aborted' || i===4) throw e;
        retryTransaction=transaction;
        // As in the Firestore SDK, desynchronise only explicitly aborted transactions.
        const delay=Math.ceil((0.5+Math.random())*Math.min(1600,300*2**i));
        await new Promise(resolve=>setTimeout(resolve,delay));
      }
    }
  }
  return {collection,runTransaction,read};
}
