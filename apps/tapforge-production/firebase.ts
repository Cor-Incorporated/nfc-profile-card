import {getApp} from 'firebase/app'
import {getAuth} from 'firebase/auth'
import {getFirestore} from 'firebase/firestore'
import {getStorage} from 'firebase/storage'
const app=getApp()
if(app.options.projectId!=='nfc-profile-card')throw Error('project mismatch')
export const auth=getAuth(app)
export const db=getFirestore(app)
export const storage=getStorage(app)
export default app
