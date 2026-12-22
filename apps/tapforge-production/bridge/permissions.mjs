import {subject} from '../server/auth.mjs'
// No ADMIN_UIDS or ADMIN_EMAILS in the source deployment. Do not invent an administrator.
export async function verifyAdminRequest(request){
 const a=request.headers.get('authorization')??''
 try{
  if(!a.startsWith('Bearer '))throw Error()
  await subject(a.slice(7))
  return {ok:false,status:403,error:'Forbidden'}
 }catch{return {ok:false,status:401,error:'Unauthorized'}}
}
