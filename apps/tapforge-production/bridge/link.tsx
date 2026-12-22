import {forwardRef,type AnchorHTMLAttributes} from 'react'
export default forwardRef<HTMLAnchorElement,AnchorHTMLAttributes<HTMLAnchorElement>&{prefetch?:boolean}>(
 function Link({prefetch,...rest},ref){return <a {...rest} ref={ref}/>}
)
