const { JSDOM } = require('jsdom');
const fs = require('fs');
const html = fs.readFileSync('index.html','utf8');
const dom = new JSDOM(html, { url:'http://localhost/', runScripts:'outside-only', resources:'usable' });
const { window } = dom;
// polyfill
window.HTMLCanvasElement.prototype.getContext = function(){ return {fillRect(){},clearRect(){},beginPath(){},moveTo(){},lineTo(){},arc(){},fill(){},stroke(){},fillText(){},measureText(){return{width:0};},createLinearGradient(){return{addColorStop(){}};},createRadialGradient(){return{addColorStop(){}};},save(){},restore(){},translate(){},rotate(){},scale(){},setTransform(){},drawImage(){},globalAlpha:1,fillStyle:'',strokeStyle:'',font:'',textAlign:'',lineWidth:1}; };
window.AudioContext = function(){ return { state:'running', resume(){return Promise.resolve();}, createOscillator(){return {type:'',frequency:{value:0},connect(){},start(){},stop(){}};}, createGain(){return {gain:{value:1,exponentialRampToValueAtTime(){}}};}, destination:{} }; };
window.webkitAudioContext = window.AudioContext;
window.requestAnimationFrame = (cb)=>setTimeout(()=>cb(Date.now()),16);
window.cancelAnimationFrame = (id)=>clearTimeout(id);
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
window.eval(script);

function setViewport(w,h){
  Object.defineProperty(window,'innerWidth',{value:w,configurable:true});
  Object.defineProperty(window,'innerHeight',{value:h,configurable:true});
  window.dispatchEvent(new window.Event('resize'));
}
function check(label,w,h){
  setViewport(w,h);
  setTimeout(()=>{
    const c = window.document.getElementById('c');
    console.log(label, w+'x'+h, 'maxHeight=', c.style.maxHeight);
  },50);
}
check('portrait 390x844',390,844);
setTimeout(()=>check('landscape 844x390',844,390),120);
setTimeout(()=>check('small 360x640',360,640),240);
setTimeout(()=>process.exit(0),360);