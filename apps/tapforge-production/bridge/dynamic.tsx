import {lazy,Suspense,type ComponentType} from 'react'
export default function dynamic(load:()=>Promise<ComponentType<any>|{default:ComponentType<any>}>,options?:{loading?:ComponentType;ssr?:boolean}){
 const Lazy=lazy(async()=>{const mod=await load();return 'default' in mod?mod:{default:mod}})
 const Fallback=options?.loading
 return function Dynamic(props:any){return <Suspense fallback={Fallback?<Fallback/>:null}><Lazy {...props}/></Suspense>}
}
