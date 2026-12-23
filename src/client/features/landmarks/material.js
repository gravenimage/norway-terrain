import { fogFadeUniformsGLSL, fogBlendGLSL, distanceFadeAlphaGLSL } from '../../shaders/shared-chunks.js';

export function landmarkMaterial(THREE,uniforms) {
  return new THREE.ShaderMaterial({
    uniforms, side: THREE.DoubleSide, transparent: true, forceSinglePass: true,
    extensions: { derivatives: true },
    vertexShader: `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      attribute vec4 paint;
      #ifdef WIND
        attribute vec4 turbine;
        uniform float hubHeight;
      #endif
      uniform vec3 uSun;
      varying vec4 vPaint;
      varying vec3 p, sun, view;
      void main(){
        p = position;
        vPaint = paint;
        sun = uSun * mat3(modelMatrix);
        #ifdef WIND
          if (paint.a > 0.5) {
            float c=cos(turbine.w), s=sin(turbine.w);
            vec2 hub=vec2(0.0,hubHeight);
            p.xz=hub+mat2(c,-s,s,c)*(p.xz-hub);
          }
          vec4 mv = viewMatrix * vec4(turbine.xyz,1.0) + modelViewMatrix * vec4(p,0.0);
        #else
          vec4 mv = modelViewMatrix * vec4(p,1.0);
        #endif
        view = mv.xyz;
        gl_Position = projectionMatrix * mv;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      ${fogFadeUniformsGLSL}
      varying vec4 vPaint;
      varying vec3 p, sun, view;
      float noiseAt(vec2 id) {
        vec3 q = fract(id.xyx * vec3(0.1031,0.1030,0.0973));
        q += dot(q, q.yzx + 33.33);
        return fract((q.x+q.y)*q.z);
      }
      float joint(vec2 uv, vec2 scale, float width, float aa) {
        vec2 d = abs(fract(uv+0.5)-0.5)*scale;
        return 1.0-smoothstep(width-aa,width+aa,min(d.x,d.y));
      }
      void main(){
        #include <logdepthbuf_fragment>
        float dist=length(view);
        vec3 dx=dFdx(p), dy=dFdy(p);
        vec3 n=normalize(cross(dx,dy));
        float aa=max(0.002,0.48*max(length(dx),length(dy)));
        float kind=floor(255.0*vPaint.a+0.5);
        vec3 col=vPaint.rgb;
        float light=0.53+0.56*max(dot(n,sun),0.0)+0.09*n.z;
        vec2 uv=abs(n.x)>abs(n.y) ? p.yz : p.xz;
        if(abs(n.z)>0.88) uv=p.xy;
        float fine=1.0-smoothstep(0.06,0.27,aa);
        if(kind==1.0 && fine>0.0){
          vec2 cell=uv/vec2(0.78,0.36);
          cell.x+=noiseAt(vec2(floor(cell.y),1.0))*1.7;
          float block=noiseAt(floor(cell))-0.5;
          float grain=noiseAt(floor(uv*13.0))-0.5;
          float mortar=joint(cell,vec2(0.78,0.36),0.014,aa);
          float strength=col.r>0.9 ? 0.29 : 1.0;
          col*=1.0+strength*fine*(block*0.38+grain*0.1-0.26*mortar);
          col.r+=strength*fine*0.045*block;
        } else if(kind==6.0 && fine>0.0){
          vec2 cell=uv/vec2(0.32,0.132);
          cell.x+=mod(floor(cell.y),2.0)*0.5;
          float mortar=joint(cell,vec2(0.32,0.132),0.009,aa);
          float weight=1.0-smoothstep(0.025,0.095,aa);
          col*=1.0+weight*(noiseAt(floor(cell))-0.5)*0.34;
          col=mix(col,vec3(0.85,0.79,0.68),weight*mortar*0.45);
        } else if(kind==7.0){
          vec2 cell=uv/vec2(0.44,0.47);
          col=mix(col,vec3(0.86,0.87,0.8),fine*joint(cell,vec2(0.44,0.47),0.023,aa));
        } else if(kind==2.0 || kind==4.0){
          vec2 size=kind==2.0 ? vec2(0.54,0.32) : vec2(4.1,0.19);
          col*=1.0-0.38*fine*joint(uv/size,size,0.014,aa);
        } else if(kind==3.0 || kind==5.0){
          bool curtain=kind==5.0;
          vec2 size=curtain ? vec2(1.54,3.42) : vec2(0.24,0.38);
          vec2 cell=uv/size;
          float visible=curtain ? 1.0-smoothstep(0.26,0.87,aa) : fine;
          float bars=joint(cell,size,curtain ? 0.067 : 0.013,aa);
          col*=1.0+visible*(0.22*noiseAt(floor(cell))-0.55*bars);
          col+=vec3(0.035,0.061,0.081)*fract(cell.y)*visible;
          light=mix(light,1.0,0.68);
        }
        col*=light * (0.82+0.18*smoothstep(0.0,2.5,p.z));
        ${fogBlendGLSL}
        ${distanceFadeAlphaGLSL}
        if(alpha<0.01) discard;
        gl_FragColor=vec4(col,alpha);
      }`,
  });
}
