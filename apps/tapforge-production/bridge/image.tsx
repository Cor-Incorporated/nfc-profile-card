import {forwardRef,type ImgHTMLAttributes} from 'react'
type Props=ImgHTMLAttributes<HTMLImageElement>&{fill?:boolean;priority?:boolean;quality?:number;unoptimized?:boolean;loader?:unknown;placeholder?:string;blurDataURL?:string;onLoadingComplete?:(image:HTMLImageElement)=>void}
export default forwardRef<HTMLImageElement,Props>(function Image({fill,priority,quality,unoptimized,loader,placeholder,blurDataURL,onLoadingComplete,onLoad,style,loading,alt='',...rest},ref){
 return <img {...rest} alt={alt} ref={ref} loading={priority?'eager':loading??'lazy'} decoding="async" referrerPolicy="no-referrer" style={fill?{position:'absolute',inset:0,width:'100%',height:'100%',...style}:style} onLoad={e=>{onLoad?.(e);onLoadingComplete?.(e.currentTarget)}}/>
})
