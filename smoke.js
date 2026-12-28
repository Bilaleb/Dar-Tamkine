const { JSDOM } = require('jsdom');
const fs = require('fs');
const html = fs.readFileSync('index.html','utf8');

const dom = new JSDOM(html, { url:'http://localhost/', runScripts:'outside-only' });
const { window } = dom;

// polyfill canvas getContext before running script
const origGetContext = window.HTMLCanvasElement.prototype.getContext;
window.HTMLCanvasElement.prototype.getContext = function(type){
  if(type==='2d') return {
    fillRect(){}, clearRect(){}, beginPath(){}, moveTo(){}, lineTo(){}, arc(){}, fill(){}, stroke(){}, fillText(){}, measureText(){return {width:0};},
    createLinearGradient(){return {addColorStop(){}};}, createRadialGradient(){return {addColorStop(){}};}, save(){}, restore(){}, translate(){}, rotate(){}, scale(){}, setTransform(){}, drawImage(){},
    globalAlpha:1, fillStyle:'', strokeStyle:'', font:'', textAlign:'', lineWidth:1, shadowColor:'', shadowBlur:0
  };
  return origGetContext.call(this,type);
};
window.AudioContext = function(){ return { state:'running', resume(){return Promise.resolve();}, createOscillator(){return {type:'',frequency:{value:0},connect(){},start(){},stop(){}};}, createGain(){return {gain:{value:1,exponentialRampToValueAtTime(){}}};}, destination:{} }; };
window.webkitAudioContext = window.AudioContext;
window.requestAnimationFrame = (cb)=>{ return setTimeout(()=>cb(Date.now()),16); };
window.cancelAnimationFrame = (id)=>clearTimeout(id);

const errors=[];
window.addEventListener('error',(e)=>{ errors.push(e.message||String(e.error)); });
const origConsoleError = console.error;
console.error = (...a)=>{ errors.push(a.join(' ')); origConsoleError(...a); };

// now execute the page script
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
try { window.eval(script); } catch(e){ errors.push('SCRIPT: '+e.message); }

setTimeout(()=>{
  try {
    const startBtn = window.document.getElementById('startBtn');
    if(startBtn) startBtn.click();
    const fr = window.document.getElementById('langFrBtn');
    if(fr) fr.click();
    const en = window.document.getElementById('langEnBtn');
    if(en) en.click();
    const dar = window.document.getElementById('langDarBtn');
    if(dar) dar.click();
  } catch(e){ errors.push('INTERACTION: '+e.message); }
  setTimeout(()=>{
    console.log('ERRORS:', errors.length);
    errors.forEach(e=>console.log(' -', e));
    process.exit(errors.length?1:0);
  }, 500);
}, 1000);