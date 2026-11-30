// PROTOTYPE — throwaway. All GLSL lives here.

export const NOISE = /* glsl */`
vec3 hash33(vec3 p){ p=fract(p*vec3(.1031,.1030,.0973)); p+=dot(p,p.yxz+33.33); return -1.+2.*fract((p.xxy+p.yxx)*p.zyx); }
float gnoise(vec3 p){
  vec3 i=floor(p), f=fract(p), u=f*f*f*(f*(f*6.-15.)+10.);
  return mix(mix(mix(dot(hash33(i),f),dot(hash33(i+vec3(1,0,0)),f-vec3(1,0,0)),u.x),
                 mix(dot(hash33(i+vec3(0,1,0)),f-vec3(0,1,0)),dot(hash33(i+vec3(1,1,0)),f-vec3(1,1,0)),u.x),u.y),
             mix(mix(dot(hash33(i+vec3(0,0,1)),f-vec3(0,0,1)),dot(hash33(i+vec3(1,0,1)),f-vec3(1,0,1)),u.x),
                 mix(dot(hash33(i+vec3(0,1,1)),f-vec3(0,1,1)),dot(hash33(i+vec3(1,1,1)),f-vec3(1,1,1)),u.x),u.y),u.z);
}
float fbm3(vec3 p){ float s=0.,a=.5; for(int i=0;i<3;i++){ s+=a*gnoise(p); p=p*2.03+7.1; a*=.5;} return s; }
float fbm5(vec3 p){ float s=0.,a=.5; for(int i=0;i<5;i++){ s+=a*gnoise(p); p=p*2.03+7.1; a*=.5;} return s; }
float fbm7(vec3 p){ float s=0.,a=.5; for(int i=0;i<7;i++){ s+=a*gnoise(p); p=p*2.03+7.1; a*=.52;} return s; }
float ridged(vec3 p){ float s=0.,a=.5; for(int i=0;i<5;i++){ float n=1.-abs(gnoise(p))*2.; s+=a*n*n; p=p*2.1+3.7; a*=.5;} return s; }
vec2 worley(vec3 p){
  vec3 i=floor(p), f=fract(p); float a=9., id=0.;
  for(int x=-1;x<=1;x++) for(int y=-1;y<=1;y++) for(int z=-1;z<=1;z++){
    vec3 g=vec3(x,y,z), h=hash33(i+g); float d=length(g+.5+.42*h-f); if(d<a){a=d; id=h.x*.5+.5;} }
  return vec2(a,id);
}
`

/** planetSurface(dir) → albedo, roughness, height. TYPE is a compile-time define. */
export const PLANET_SURFACE = /* glsl */`
uniform vec3 uSeed; uniform vec3 uCapDir; uniform float uCapCos; uniform float uTime;
float craters(vec3 p){ vec2 w=worley(p); float r=.28+.2*w.y; float d=w.x/r;
  return d<1. ? (d*d-1.)*.55+smoothstep(.75,1.,d)*.5 : .5*exp(-(d-1.)*6.); }
void planetSurface(vec3 d, out vec3 col, out float rough, out float h, out float land){
  vec3 p=d+uSeed; rough=.9; land=1.;
  float cap=smoothstep(uCapCos-.25,uCapCos+.1,dot(d,uCapDir));
#if TYPE==0 || TYPE==1
  vec3 w=vec3(fbm3(p*1.7),fbm3(p*1.7+5.2),fbm3(p*1.7+9.1));
  #if TYPE==0
    float c=fbm7(p*1.45+w*.9)*1.5+.03+cap*.22; float sea=.0;
  #else
    float c=fbm7(p*2.1+w*.8)*1.35-.2+cap*.3; float sea=.0;
  #endif
  h=c; land=smoothstep(sea-.004,sea+.006,c);
  float lat=abs(d.y), moist=fbm3(p*3.+4.)+.5-.5*abs(lat-.35);
  float det=fbm5(p*14.);
  vec3 ocean=mix(vec3(.004,.018,.06),vec3(.008,.07,.14),smoothstep(-.55,0.,c));
  ocean=mix(ocean,vec3(.03,.25,.27),smoothstep(-.09,-.0,c)*(TYPE==1?1.:.75));
  vec3 grass=mix(vec3(.17,.15,.06),vec3(.045,.11,.03),smoothstep(.1,.6,moist+det*.6));
  vec3 dry=vec3(.36,.26,.14);
  vec3 g=mix(grass,dry,smoothstep(.15,.5,fbm3(p*2.2+2.)+.35-lat)*.75);
  g=mix(vec3(.4,.34,.22),g,smoothstep(.006,.03,c));
  g=mix(g,vec3(.17,.14,.12)*(1.+det),smoothstep(.24,.42,c-cap*.16+det*.15));
  float snow=smoothstep(.74,.84,lat+det*.12+max(c,0.)*.25);
  g=mix(g,vec3(.62,.66,.7),max(snow,smoothstep(.6,.78,c-cap*.32+det*.1)));
  col=mix(mix(ocean,vec3(.75,.82,.88),smoothstep(.88,.93,lat+det*.1)),g,land);
  col*=1.+det*.35*land; rough=mix(.28,.92,land); h=max(c,0.)+det*.05*land;
#elif TYPE==2
  float w=fbm5(p*1.8); float r=ridged(p*2.3+w); float f=fbm7(p*3.2+w*1.4);
  h=r*.45+f*.45; float canyon=smoothstep(.06,.0,abs(fbm5(p*1.3+w*.5)))*smoothstep(.1,.35,fbm3(p*1.1+8.)+.25);
  col=mix(vec3(.46,.24,.11),vec3(.62,.4,.22),smoothstep(-.3,.45,f)); col=mix(col,vec3(.23,.1,.06),smoothstep(.1,.5,r-.35+w*.5));
  col=mix(col,vec3(.14,.06,.04),canyon*.8); h-=canyon*.4;
  float dunes=sin((p.x*.6+p.y*2.+fbm3(p*6.)*.6)*70.)*.5+.5; col*=.94+.1*dunes*smoothstep(.1,-.2,f);
  col=mix(col,vec3(.8,.78,.75),smoothstep(.9,.96,abs(d.y)+f*.08));
#elif TYPE==3
  float f=fbm7(p*3.); h=f*.3; float s=1.;
  h+=craters(p*2.6)*.5*.9; h+=craters(p*6.3+3.)*.28; h+=craters(p*15.+9.)*.12;
  float maria=smoothstep(.02,.22,fbm3(p*1.3+2.)); col=mix(vec3(.3,.28,.26),vec3(.11,.105,.11),maria*.85);
  col*=1.+.45*h+f*.3; float ray=smoothstep(.55,.9,fbm5(p*5.+craters(p*2.6)*2.)); col+=ray*.06;
#elif TYPE==4
  float t=uTime*.004; vec3 w=vec3(fbm5(p*vec3(1.4,4.,1.4)+t),fbm5(p*vec3(2.,6.,2.)+4.-t),0.);
  float la=d.y+w.x*.07+w.y*.025; float b=sin(la*17.+fbm3(vec3(la*5.,1.,uSeed.x))*5.); float b2=sin(la*46.+w.x*6.);
  float turb=fbm7(vec3(p.x*3.,p.y*13.,p.z*3.)+w*2.6+t);
  col=mix(vec3(.5,.3,.17),vec3(.76,.64,.48),b*.5+.5); col=mix(col,vec3(.34,.17,.1),smoothstep(.35,1.,b2)*.42);
  col=mix(col,vec3(.86,.79,.68),smoothstep(.1,.5,turb)*.5); col*=1.+turb*.5;
  vec3 sc=normalize(vec3(.55,-.36,.75)); vec3 q=(d-sc)*vec3(1.,2.1,1.); float sd=length(q);
  float sw=fbm5(d*9.+vec3(sd*14.)); col=mix(col,mix(vec3(.6,.2,.1),vec3(.82,.5,.34),sw+.5),smoothstep(.34,.2,sd+sw*.06));
  col=mix(col,vec3(.32,.26,.24),smoothstep(.62,.97,abs(d.y))*.7); h=turb*.05; rough=1.;
#else
  float t=uTime*.003; float w=fbm5(p*vec3(1.2,3.,1.2)+t); float la=d.y+w*.05;
  float b=sin(la*11.+fbm3(vec3(la*3.,uSeed.x,0.))*4.); float turb=fbm5(vec3(p.x*2.,p.y*11.,p.z*2.)+w*2.);
  col=mix(vec3(.07,.2,.38),vec3(.2,.43,.6),b*.3+.5); col=mix(col,vec3(.42,.66,.76),smoothstep(.15,.5,turb)*.4);
  col+=vec3(.3,.34,.36)*smoothstep(.3,.5,fbm5(vec3(p.x*5.,p.y*34.,p.z*5.)+w))*.3; h=0.; rough=1.;
#endif
}
float cloudField(vec3 d){
#if TYPE==0 || TYPE==1
  float t=uTime*.0035; float cs=cos(t),sn=sin(t); d.xz=mat2(cs,-sn,sn,cs)*d.xz; vec3 p=d+uSeed*1.3;
  vec3 w=vec3(fbm3(p*2.2),fbm3(p*2.2+3.),fbm3(p*2.2+8.)); float c=fbm7(p*vec3(2.3,3.1,2.3)+w*1.5+t);
  return smoothstep(.02,.42,c+(TYPE==1?.06:.0));
#elif TYPE==2
  return smoothstep(.16,.6,fbm5((d+uSeed)*vec3(2.,4.,2.)+uTime*.004))*.35;
#else
  return 0.;
#endif
}
`

export const PLANET_VERT = /* glsl */`
varying vec3 vDir; varying vec3 vView;
uniform vec3 uCam;
void main(){ vDir=normalize(position); vView=uCam-position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }
`
export const PLANET_FRAG = /* glsl */`
precision highp float;
varying vec3 vDir; varying vec3 vView;
uniform vec3 uSun; uniform vec3 uAtmo; uniform float uAtmoK; uniform float uCity; uniform float uBump; uniform float uSurf;
${NOISE}
${PLANET_SURFACE}
void main(){
  vec3 d=normalize(vDir), V=normalize(vView); vec3 col; float rough,h,land; planetSurface(d,col,rough,h,land);
  vec3 dx=dFdx(d), dy=dFdy(d); float hx=dFdx(h), hy=dFdy(h); vec3 r1=cross(dy,d), r2=cross(d,dx);
  float det=dot(dx,r1); vec3 grad=sign(det)*(hx*r1+hy*r2);
  vec3 N=normalize(abs(det)*d-grad*uBump*clamp(.011/length(fwidth(d)),0.,1.)); if(!(dot(N,N)>.5)) N=d;
  float ndl=dot(N,uSun), g=dot(d,uSun);
  float day=smoothstep(-.12,.22,g); float diff=max(ndl,0.)*smoothstep(-.1,.1,g);
  vec3 tint=mix(vec3(1.,.45,.22),vec3(1.),smoothstep(0.,.3,g));
  float cs=cloudField(normalize(d+uSun*.02)); diff*=1.-.55*cs*(1.-uSurf);
  vec3 c=col*diff*1.75*tint + col*.012;
  #if TYPE==0 || TYPE==1
    vec3 H=normalize(uSun+V); float sp=pow(max(dot(N,H),0.),70.)*(1.-land)*(1.-cs); c+=vec3(1.,.88,.7)*sp*1.1*day;
  #endif
  #if TYPE<=3
    float w1=worley(d*95.).x, w2=worley(d*230.).x; float net=smoothstep(.06,.0,abs(fbm3(d*13.+uSeed)))*.35; float grid=pow(max(0.,1.-w1*1.9),4.)*.8+pow(max(0.,1.-w2*1.8),3.)*.9+net*pow(max(0.,1.-w2),2.);
    float region=smoothstep(.02,.4,fbm5(d*4.5+uSeed)+.16*smoothstep(.2,1.,dot(d,uCapDir)));
    c+=vec3(1.,.66,.3)*grid*region*land*uCity*(1.-smoothstep(-.18,.06,g))*2.6;
  #endif
  float fr=pow(clamp(1.-dot(d,V),0.,1.),3.); c=mix(c,uAtmo*day*1.25,clamp(fr*uAtmoK,0.,.9)); c+=uAtmo*day*.05*uAtmoK;
  gl_FragColor=vec4(c,1.);
}
`
export const CLOUD_FRAG = /* glsl */`
precision highp float;
varying vec3 vDir; varying vec3 vView; uniform vec3 uSun,uView; uniform float uSurf;
${NOISE}
${PLANET_SURFACE}
void main(){ vec3 d=normalize(vDir); float c=cloudField(d); float c2=cloudField(normalize(d+uSun*.03));
  float g=dot(d,uSun); float day=smoothstep(-.12,.3,g); vec3 tint=mix(vec3(1.,.42,.2),vec3(1.),smoothstep(0.,.35,g));
  float shade=clamp(1.-(c2-c)*.9-.25*c,.35,1.); float a=c*.92; a*=1.-uSurf*smoothstep(-.1,.55,dot(d,uView)+c*.12);
  gl_FragColor=vec4(vec3(1.3)*shade*day*tint+.004,a*(.06+.94*day)); }
`
/** Halo from the exact closest approach of the view ray to the planet centre. */
export const ATMO_FRAG = /* glsl */`
precision highp float;
varying vec3 vDir; varying vec3 vView; uniform vec3 uCam,uSun,uAtmo; uniform float uAtmoK,uThick;
void main(){ vec3 rd=normalize(-vView); float b=length(cross(uCam,rd)); float tc=-dot(uCam,rd); vec3 q=normalize(uCam+rd*max(tc,0.));
  float hgt=max(b-1.,0.); float a=exp(-hgt/uThick)*smoothstep(uThick*5.5,0.,hgt); float g=dot(q,uSun); float day=smoothstep(-.35,.45,g);
  float fwd=pow(max(dot(rd,uSun),0.),6.); vec3 c=mix(vec3(1.,.38,.16),uAtmo,smoothstep(-.12,.35,g))*(1.+fwd*2.);
  gl_FragColor=vec4(c*a*day*uAtmoK*1.15,1.); }
`
export const SUN_FRAG = /* glsl */`
precision highp float;
varying vec3 vDir; varying vec3 vView; uniform float uTime; uniform vec3 uTint;
${NOISE}
void main(){ vec3 d=normalize(vDir); float mu=max(dot(d,normalize(vView)),0.); float t=uTime*.06;
  float gr=1.-worley(d*15.+vec3(t)+fbm3(d*6.+t)*1.2).x; float f=fbm5(d*3.5+vec3(0.,t,0.)+fbm3(d*5.-t)*.8);
  float spot=smoothstep(.22,.42,fbm3(d*2.1+vec3(t*.2))); float I=.75+.5*gr*gr+f*.9-spot*.75;
  float limb=.45+.55*mu; vec3 c=mix(vec3(1.,.2,.02),uTint,smoothstep(.2,1.1,I*limb)); c=mix(c,vec3(1.,.96,.85),smoothstep(.95,1.6,I*limb));
  gl_FragColor=vec4(c*(.35+.95*I)*limb*1.05+vec3(1.,.3,.06)*pow(clamp(1.-mu,0.,1.),3.)*.8,1.); }
`
export const CORONA_FRAG = /* glsl */`
precision highp float;
varying vec2 vUv; uniform float uTime; uniform vec3 uTint; uniform float uR,uGain;
${NOISE}
void main(){ vec2 p=vUv*2.-1.; float r=length(p); if(r>1.) discard; float x=max(r-uR,0.)/(1.-uR); vec2 dir=p/max(r,1e-4);
  float n=fbm5(vec3(dir*2.2,uTime*.05-x*.6))+.5*fbm5(vec3(dir*6.,uTime*.08-x*1.4)); float rays=.6+.9*n;
  float a=exp(-x*16.)*.55*rays+exp(-x*5.)*.1*rays+exp(-x*42.)*.9; a*=smoothstep(1.,.35,r); a*=smoothstep(uR*.9,uR*1.02,r)*.75+.25;
  gl_FragColor=vec4(uTint*a*uGain,1.); }
`
export const QUAD_VERT = /* glsl */`varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`

export const POINTS_VERT = /* glsl */`
attribute float aSize; attribute vec3 aColor; varying vec3 vC; varying float vA; uniform float uPix,uGain,uNear,uMin,uMax;
void main(){ vec4 mv=modelViewMatrix*vec4(position,1.); float dist=length(mv.xyz); float px=uPix*aSize/dist; float k=clamp(px/uMin,.0,1.);
  gl_PointSize=clamp(px,uMin,uMax); vA=uGain*mix(.1,1.,k*k)*smoothstep(uNear,uNear*3.,dist); vC=aColor;
  gl_Position=projectionMatrix*mv; if(vA<.002) gl_Position=vec4(2.,2.,2.,1.); }
`
export const POINTS_FRAG = /* glsl */`
varying vec3 vC; varying float vA; uniform float uSoft;
void main(){ vec2 p=gl_PointCoord*2.-1.; float r=dot(p,p); if(r>1.) discard; float a=mix(exp(-r*4.),pow(1.-r,2.5),uSoft); gl_FragColor=vec4(vC*a*vA,1.); }
`
/** Baked once per system into a cubemap: the nebula sky you sit in. */
export const SKY_FRAG = /* glsl */`
precision highp float;
varying vec3 vDir; uniform vec3 uA,uB,uAxis; uniform float uSeedF;
${NOISE}
void main(){ vec3 d=normalize(vDir); vec3 p=d*1.5+uSeedF; vec3 w=vec3(fbm5(p),fbm5(p+3.7),fbm5(p+8.1)); float n=fbm7(p*1.4+w*1.9); float m=fbm7(p*2.6-w*1.4+5.);
  float band=exp(-pow(dot(d,uAxis)*2.6,2.)); float gas=smoothstep(.0,.65,n+.22*band+.04); float dust=smoothstep(.02,.4,m+.1);
  vec3 c=mix(uA,uB,smoothstep(-.3,.35,m+w.x))*gas*gas*2.3; c+=vec3(.16,.13,.11)*band*(.35+.9*smoothstep(-.2,.5,fbm5(p*4.)))*.5; c*=1.-.82*dust*(.35+.65*band);
  vec2 s=worley(d*55.); float st=pow(max(0.,1.-s.x*7.),4.)*step(.5,s.y)*(.4+3.*pow(s.y,8.)); vec2 s2=worley(d*170.+7.); st+=pow(max(0.,1.-s2.x*3.4),4.)*.35*s2.y*(.35+band*1.8);
  vec3 sc=mix(vec3(1.,.72,.5),vec3(.65,.8,1.),s.y); c+=sc*st*1.5; gl_FragColor=vec4(max(c,0.),1.); }
`
export const SKY_VERT = /* glsl */`varying vec3 vDir; void main(){ vDir=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`

export const HOLO_VERT = /* glsl */`varying vec3 vN; varying vec3 vP; varying vec3 vW; 
void main(){ vec4 mv=modelViewMatrix*vec4(position,1.); vN=normalize(normalMatrix*normal); vP=mv.xyz; vW=position; gl_Position=projectionMatrix*mv; }`
export const HOLO_FRAG = /* glsl */`varying vec3 vN; varying vec3 vP; varying vec3 vW; uniform vec3 uColor; uniform float uTime,uK;
void main(){ float f=pow(clamp(1.-abs(dot(normalize(vN),normalize(vP))),0.,1.),1.6); float s=.55+.45*sin(gl_FragCoord.y*1.3-uTime*7.); gl_FragColor=vec4(uColor*(f*.85+.1)*s*uK,1.); }`

/** Far view of a galaxy: the photo itself (or a blurred density map), masked to the disc. */
export const DISC_FRAG = /* glsl */`
varying vec2 vUv; uniform sampler2D uMap; uniform vec4 uXf; uniform vec3 uSq; uniform float uK;
void main(){ vec2 p=vUv*2.-1.; float r=length(p); if(r>1.) discard; vec2 q=vec2(p.x,-p.y*uSq.x); q=vec2(q.x*uXf.z-q.y*uXf.w,q.x*uXf.w+q.y*uXf.z)*uSq.y;
  vec2 u=vec2(uXf.x+q.x,uXf.y+q.y); vec3 c=texture2D(uMap,vec2(u.x,1.-u.y)).rgb; c=max(c-.018,0.); c*=smoothstep(1.,.55,r); gl_FragColor=vec4(c*uK,1.); }`
