import {OCR_PROMPT} from './prompt.mjs';
import {contactOf} from './contact.mjs';
// Bindings must be set on the private service only. Do not log request/response bodies.
export function geminiProvider(env) {
  const key=env.GEMINI_API_KEY;
  const primary=env.GEMINI_MODEL?.trim()||'gemini-4-hydrogen';
  const fallback=env.GEMINI_FALLBACK_MODEL?.trim()||'gemini-2.5-flash';
  if(typeof key!=='string'||!key||/\s/.test(key)||![primary,fallback].every(m=>/^gemini-[a-z0-9.-]+$/.test(m)))
    return null;
  return async ({image,mimeType})=>{
    const start=Date.now(),signal=AbortSignal.timeout(27000);
    const body=JSON.stringify({contents:[{role:'user',parts:[{inlineData:{data:image,mimeType}},{text:OCR_PROMPT}]}],
      generationConfig:{responseMimeType:'application/json',temperature:0.1,topP:0.8,topK:40,maxOutputTokens:2048}});
    for(const model of new Set([primary,fallback])) {
      const res=await fetch('https://generativelanguage.googleapis.com/v1beta/models/'+model+':generateContent',
        {method:'POST',redirect:'manual',signal,headers:{'Content-Type':'application/json','x-goog-api-key':key},body});
      const response=await res.json();
      if(!res.ok) {
        const message=response?.error?.message;
        const absent=typeof message==='string'&&message.includes('models/'+model)&&
          ((res.status===404&&/\bnot found\b/i.test(message))||([400,404].includes(res.status)&&/\bis not supported for\b/i.test(message)));
        if(absent&&model===primary&&fallback!==primary) continue;
        // Explicit rejection, never retry authentication errors or throttling.
        if([400,401,403,404,429].includes(res.status))
          return {success:false,rejected:true,status:res.status===429?429:500};
        throw Error('unconfirmed response');
      }
      const candidate=response?.candidates?.[0];
      if(candidate?.finishReason!=='STOP'||!Array.isArray(candidate.content?.parts))throw Error('unconfirmed response');
      const json=candidate.content.parts.filter(p=>!p.thought&&typeof p.text==='string').map(p=>p.text).join('').trim()
        .replace(/^\x60{3}(?:json)?\s*/i,'').replace(/\s*\x60{3}$/,'');
      const data=contactOf(JSON.parse(json));
      if(!Object.values(data).some(v=>v.length)) throw Error('empty contact');
      return {success:true,data,processingTime:Date.now()-start};
    }
    throw Error('unavailable');
  };
}
