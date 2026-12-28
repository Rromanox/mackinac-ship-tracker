# Colors of the home page flight, matched to daylight from the Freighter Cam: gentle on the first view, full on the last
import numpy as np,sys,os
from PIL import Image
X=[0,.2,.4,.6,.8,.92,1]
G={'day':([0,.11,.24,.385,.565,.80,.95],2.25,.35),'gold':([0,.16,.335,.52,.71,.87,.97],1.25,.3),'grey':([0,.15,.32,.49,.67,.84,.95],1.15,.35),'night':([0,.2,.4,.6,.8,.92,1],1,0)}
def grade(im,v,p):
    Y,sat,k0=G[v]; k=k0+(1-k0)*(lambda t:t*t*(3-2*t))(min(1,max(0,(p-.15)/.6)))
    if v=='night': return im
    a=np.asarray(im,dtype=np.float32)/255; L=a@np.array([.2126,.7152,.0722],np.float32); lut=np.interp(np.linspace(0,1,1024),X,np.array(Y)).astype(np.float32); lut=np.linspace(0,1,1024,dtype=np.float32)*(1-k)+lut*k
    n=lut[(L*1023).astype(np.int32)]; c=(a.max(-1)-a.min(-1)); s=(1+(sat-1)*k*np.clip(1.15-1.9*c,0,1))[...,None]; r=(n/np.maximum(L,1e-3))[...,None]; b=a*r; b=n[...,None]+(b-n[...,None])*s
    return Image.fromarray((np.clip(b,0,1)*255+.5).astype(np.uint8))
if __name__=='__main__':
    S=sys.argv[1]; W=Image.new('RGB',(480*4,270*8))
    for j,v in enumerate(G):
        for i,f in enumerate((0,60,120,180)):
            im=Image.open(f'{S}/fl4/{v}/f{f:03d}.jpg').convert('RGB').resize((480,270)); W.paste(im,(i*480,j*540)); W.paste(grade(im,v,f/180),(i*480,j*540+270))
    W.save(S+'/ph/gr.jpg',quality=92)
