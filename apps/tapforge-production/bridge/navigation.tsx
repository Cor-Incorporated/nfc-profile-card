import {useMemo} from 'react'
function go(href:string,replace=false){
 const url=new URL(href,location.href)
 if(url.origin!==location.origin||url.username||url.password)throw Error('invalid route')
 if(url.href===location.href)return
 if(replace)location.replace(url.href)
 else location.assign(url.href)
}
const router={push:(href:string)=>go(href),replace:(href:string)=>go(href,true),back:()=>history.back(),refresh:()=>location.reload()}
export const useRouter=()=>router
export const usePathname=()=>location.pathname
export const useSearchParams=()=>useMemo(()=>new URLSearchParams(location.search),[location.search])
