// In-page bot used by the automated balance / check runner.
// It drives the real game loop through window.__owTest (touch input + update step),
// walks with A* on a 42-unit grid over the real collision map, and reports metrics.
export const BOT_SOURCE = String.raw`
(() => {
  const T=()=>window.__owTest;
  const info=()=>T().owinfo();

  function mkGrid(minX,maxX,minZ,maxZ,step){
    const nx=Math.floor((maxX-minX)/step)+1, nz=Math.floor((maxZ-minZ)/step)+1;
    const free=new Uint8Array(nx*nz);
    for(let iz=0;iz<nz;iz++) for(let ix=0;ix<nx;ix++){
      const x=minX+ix*step, z=minZ+iz*step;
      const c=T().resolve(x,z,24);
      free[iz*nx+ix]=(Math.abs(c.x-x)<1 && Math.abs(c.z-z)<1)?1:0;
    }
    return {minX,maxX,minZ,maxZ,step,nx,nz,free};
  }
  function getGrid(){
    if(!window.__botGrid) window.__botGrid=mkGrid(-2470,2470,-2920,2470,42);
    return window.__botGrid;
  }
  function nearestFree(g,ix,iz){
    if(ix<0||iz<0||ix>=g.nx||iz>=g.nz) return null;
    if(g.free[iz*g.nx+ix]) return [ix,iz];
    for(let r=1;r<7;r++) for(let dz=-r;dz<=r;dz++) for(let dx=-r;dx<=r;dx++){
      if(Math.abs(dx)!==r && Math.abs(dz)!==r) continue;
      const x=ix+dx,z=iz+dz; if(x<0||z<0||x>=g.nx||z>=g.nz) continue;
      if(g.free[z*g.nx+x]) return [x,z];
    }
    return null;
  }
  function astar(g, sx,sz, tx,tz){
    const s=nearestFree(g, Math.round((sx-g.minX)/g.step), Math.round((sz-g.minZ)/g.step));
    const e=nearestFree(g, Math.round((tx-g.minX)/g.step), Math.round((tz-g.minZ)/g.step));
    if(!s||!e) return null;
    const N=g.nx*g.nz, start=s[1]*g.nx+s[0], goal=e[1]*g.nx+e[0];
    const gs=new Float32Array(N).fill(Infinity), f=new Float32Array(N).fill(Infinity), came=new Int32Array(N).fill(-1), closed=new Uint8Array(N);
    const heap=[];
    const push=(i)=>{ heap.push(i); let k=heap.length-1; while(k>0){ const p=(k-1)>>1; if(f[heap[p]]<=f[heap[k]]) break; const tmp=heap[p]; heap[p]=heap[k]; heap[k]=tmp; k=p; } };
    const pop=()=>{ const top=heap[0], last=heap.pop(); if(heap.length){ heap[0]=last; let k=0; for(;;){ const l=2*k+1,r=l+1; let m=k; if(l<heap.length&&f[heap[l]]<f[heap[m]]) m=l; if(r<heap.length&&f[heap[r]]<f[heap[m]]) m=r; if(m===k) break; const tmp=heap[m]; heap[m]=heap[k]; heap[k]=tmp; k=m; } } return top; };
    const h=(i)=>{ const x=i%g.nx, z=(i/g.nx)|0; return Math.abs(x-e[0])+Math.abs(z-e[1]); };
    gs[start]=0; f[start]=h(start); push(start);
    while(heap.length){
      const cur=pop(); if(cur===goal) break; if(closed[cur]) continue; closed[cur]=1;
      const cx=cur%g.nx, cz=(cur/g.nx)|0;
      const nb=[[cx+1,cz],[cx-1,cz],[cx,cz+1],[cx,cz-1]];
      for(let k=0;k<4;k++){
        const x=nb[k][0], z=nb[k][1];
        if(x<0||z<0||x>=g.nx||z>=g.nz) continue;
        const ni=z*g.nx+x; if(!g.free[ni]||closed[ni]) continue;
        const ng=gs[cur]+1; if(ng<gs[ni]){ gs[ni]=ng; f[ni]=ng+h(ni); came[ni]=cur; push(ni); }
      }
    }
    if(came[goal]<0 && goal!==start) return null;
    const path=[]; let cur=goal, guard=0;
    while(cur>=0 && guard++<8000){ const x=cur%g.nx, z=(cur/g.nx)|0; path.push({x:g.minX+x*g.step, z:g.minZ+z*g.step}); cur=came[cur]; }
    path.reverse();
    path.push({x:tx,z:tz});
    return path;
  }

  function run(missionNo, diff, opts){
    opts=opts||{};
    const dt=1/60, maxT=opts.maxT||150;
    T().resetInput(); T().difficulty(diff); T().daily(false);
    T().setup(missionNo);
    const dashAllowed=opts.dash!==false;
    const g=getGrid();
    let path=null, targetKey='', pathI=0, stuckT=0, lx=0, lz=0, peakAlert=0, hits=0, replans=0, done=false, t=0;
    let startInfo=info(), lastDignity=startInfo.dignity;
    const timerStart=(missionNo===2?startInfo.timer:null);
    const steps=Math.round(maxT/dt);
    for(let i=0;i<steps;i++){
      t+=dt;
      const inf=info();
      if(inf.state!=='MISSION_'+missionNo){ done=true; break; }
      if(inf.alert>peakAlert) peakAlert=inf.alert;
      if(inf.dignity<lastDignity){ hits++; lastDignity=inf.dignity; }
      if(inf.dignity<=0) break;
      let target=null;
      if(missionNo===1){
        if(!inf.passport){ target={x:-1720,z:-1525}; targetKey='passport'; }
        else { target={x:-1500,z:-1213}; targetKey='taxi'; }
      } else if(missionNo===2){
        let best=null, bd=1e18; const bl=window.__OW.bagList;
        for(let k=0;k<bl.length;k++){ const b=bl[k]; if(b.taken) continue; const dx=b.x-inf.px, dz=b.z-inf.pz, d=dx*dx+dz*dz; if(d<bd){ bd=d; best=b; } }
        if(best){ target={x:best.x,z:best.z}; targetKey='bag:'+Math.round(best.x)+','+Math.round(best.z); }
      } else {
        target={x:0,z:-2420}; targetKey='gate';
      }
      if(!target){ T().input(0,0,false); T().step(dt); continue; }
      const dx=target.x-inf.px, dz=target.z-inf.pz, dist=Math.hypot(dx,dz);
      if(missionNo===3){
        const ringD=Math.hypot(inf.px, inf.pz+2420);
        // safe zone: stop moving and let the alert cool down, then step onto the ring centre
        if(ringD<240 && inf.alert>window.MISSION_CONFIG.m3.winAlert-1){ T().input(0,0,false); T().step(dt); continue; }
      }
      if(dist < (missionNo===2?55:36)){ T().input(0,0,false); T().step(dt); continue; }
      if(!path || targetKey!==path.key || pathI>=path.length || stuckT>0.35){
        const p=astar(g, inf.px, inf.pz, target.x, target.z);
        if(p){ path=p; path.key=targetKey; pathI=0; replans++; }
        stuckT=0;
      }
      if(!path){ T().input(0,0,false); T().step(dt); continue; }
      let wp=path[pathI]||path[path.length-1];
      while(pathI<path.length-1 && Math.hypot(wp.x-inf.px, wp.z-inf.pz)<30){ pathI++; wp=path[pathI]; }
      const wx=wp.x-inf.px, wz=wp.z-inf.pz;
      if(Math.hypot(wx,wz)<8 && pathI>=path.length-1){ T().input(0,0,false); T().step(dt); continue; }
      T().cam(Math.atan2(wx,wz));
      T().input(0,1,dashAllowed);
      T().step(dt);
      const moved=Math.hypot(inf.px-lx, inf.pz-lz);
      if(moved<0.4) stuckT+=dt; else stuckT=0;
      lx=inf.px; lz=inf.pz;
    }
    T().resetInput();
    const end=info(); const mi=T().missionInfo();
    const completed=(end.state==='TRANSITION'||end.state==='VICTORY'||end.state==='MISSION_'+(missionNo+1));
    return { mission:missionNo, difficulty:diff, profile:opts.profile||(dashAllowed?'skilled':'casual'), completed:completed, timedOut:!done, simTime:+t.toFixed(1),
      timeLeft:(missionNo===2?Math.round(end.timer):null), timerStart:timerStart, dignity:end.dignity, hits:hits, peakAlert:Math.round(peakAlert),
      cash:mi.cash, goal:mi.goal, passport:end.passport, bagsLeft:end.bagsLeft, coins:end.coins, replans:replans, finalState:end.state };
  }

  window.__bot={ run:run, grid:getGrid, astar:astar };
})();
`;
