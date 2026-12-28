import fs from 'node:fs';import zlib from 'node:zlib';import sharp from 'sharp';
const D=import.meta.dirname+'/../public/geo/',m=JSON.parse(fs.readFileSync(D+'meta.json')),out=process.argv[2];const ims=[];
for(const k of ['far','near']){const t=m[k],b=zlib.gunzipSync(fs.readFileSync(D+k+'.bin')),h=new Int16Array(b.buffer,b.byteOffset,t.w*t.h);const ph=await sharp(D+k+'.jpg').resize(t.w,t.h,{fit:'fill'}).removeAlpha().raw().toBuffer();
for(let i=0;i<h.length;i++)if(h[i]<0){ph[i*3]=20;ph[i*3+1]=60+h[i]/60;ph[i*3+2]=130+h[i]/40}
ims.push(await sharp(ph,{raw:{width:t.w,height:t.h,channels:3}}).resize({height:800}).png().toBuffer())}
const a=await sharp(ims[0]).metadata();await sharp({create:{width:a.width+810,height:800,channels:3,background:'#000'}}).composite([{input:ims[0],left:0,top:0},{input:ims[1],left:a.width+10,top:0}]).jpeg({quality:80}).toFile(out);
