import {ProfileAnalyticsTracker} from '@/components/profile/ProfileAnalyticsTracker'
import {ProfileFloatingActions} from '@/components/profile/ProfileFloatingActions'
import {TraditionalProfile} from '@/components/profile/TraditionalProfile'
import {SimpleRenderer} from '@/components/profile/SimpleRenderer'
export default function PublicPage(){
 const {user,design}=JSON.parse(document.getElementById('published-profile')!.textContent!)
 const username=user.username
 const [firstName,...other]=String(user.name||'').split(' ')
 const vcardData={firstName,lastName:other.join(' '),organization:user.company||'',title:user.position||'',email:user.email||'',workPhone:user.phone||'',url:user.website||'',workAddress:user.address?{street:user.address}:undefined}
 return <>
 {design?<SimpleRenderer components={design.components} background={design.background}/>:<TraditionalProfile user={user} vcardData={vcardData} username={username}/>}
 <ProfileFloatingActions username={username} photoURL={user.photoURL} variant={design?'full':'minimal'}/>
 <ProfileAnalyticsTracker username={username}/>
 <footer className="w-full py-6 mt-12 border-t border-gray-200 bg-white/50 backdrop-blur">
  <div className="container mx-auto px-4 text-center"><p className="text-sm text-gray-600">
   <a className="font-semibold text-blue-600 hover:text-blue-700 hover:underline" href="https://tapforge.pages.dev/" target="_blank" rel="noopener noreferrer">TapForge</a>
   {' powered by '}
   <a className="font-semibold text-blue-600 hover:text-blue-700 hover:underline" href="https://cor-jp.com/" target="_blank" rel="noopener noreferrer">Cor.Inc.</a>
  </p></div>
 </footer>
 </>
}
