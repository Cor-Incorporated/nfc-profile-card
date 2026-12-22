// The latest unsaved result can only be reconstructed with the same bytes.
// Neither the image nor a plaintext OCR card is retained in a replay receipt.
import {Buffer} from 'node:buffer'
const utf8=new TextEncoder()
async function key(uid,id,source){
 const material=await crypto.subtle.importKey('raw',utf8.encode(source.image),'HKDF',false,['deriveKey'])
 return crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:utf8.encode('TapForge OCR v1 '+id),
   info:utf8.encode(JSON.stringify([uid,source.mimeType]))},material,{name:'AES-GCM',length:256},false,['encrypt','decrypt'])
}
const enc=b=>Buffer.from(b).toString('base64')
export async function seal(uid,id,source,data){
 const iv=crypto.getRandomValues(new Uint8Array(12))
 const value=await crypto.subtle.encrypt({name:'AES-GCM',iv},await key(uid,id,source),utf8.encode(JSON.stringify(data)))
 return {iv:enc(iv),value:enc(value)}
}
export async function recover(uid,id,source,sealed){
 const value=await crypto.subtle.decrypt({name:'AES-GCM',iv:Buffer.from(sealed.iv,'base64')},await key(uid,id,source),Buffer.from(sealed.value,'base64'))
 return JSON.parse(new TextDecoder().decode(value))
}
