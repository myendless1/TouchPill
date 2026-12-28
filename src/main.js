ObjC.import("Cocoa");
ObjC.import("CoreGraphics");
ObjC.import("ApplicationServices");
try { ObjC.import("ServiceManagement"); } catch (e) {}

var DEFAULTS_PREFIX = "DoubaoVoiceButton_";

// Supported voice modifier key presets (macOS virtual keycodes)
var KEY_PRESETS = {
  auto:         { code: null, label: "自动（跟随豆包）", shortLabel: "Option ⌥" },
  left_option:  { code: 58,   label: "左 Option (⌥)",   shortLabel: "Option ⌥" },
  right_option: { code: 61,   label: "右 Option (右⌥)",  shortLabel: "右 ⌥" },
  right_cmd:    { code: 54,   label: "右 Command (右⌘)", shortLabel: "右 ⌘" },
  left_cmd:     { code: 55,   label: "左 Command (左⌘)", shortLabel: "左 ⌘" },
  fn_key:       { code: 63,   label: "Fn / 地球键",      shortLabel: "Fn" }
};

var CODE_TO_SHORT_LABEL = {
  58: "Option ⌥",
  61: "右 ⌥",
  54: "右 ⌘",
  55: "左 ⌘",
  63: "Fn",
  56: "左 Shift",
  60: "右 Shift",
  59: "左 Ctrl",
  62: "右 Ctrl"
};

// Built-in macOS screenshot shortcuts
var SCREENSHOT_PRESETS = {
  area_file: {
    menuTitle: "  区域截屏（⌘⇧4，存桌面）",
    shortLabel: "⌘⇧4"
  },
  area_clip: {
    menuTitle: "  区域截屏到剪贴板（⌘⌃⇧4）",
    shortLabel: "剪贴板"
  },
  toolbar: {
    menuTitle: "  截屏工具栏（⌘⇧5，含录屏）",
    shortLabel: "⌘⇧5"
  },
  full_file: {
    menuTitle: "  全屏截屏（⌘⇧3）",
    shortLabel: "⌘⇧3"
  }
};

ObjC.import('Cocoa');
ObjC.bindFunction('mach_host_self',['unsigned int',[]]);
ObjC.bindFunction('host_statistics',['int',['unsigned int','int','void *','void *']]);
ObjC.bindFunction('host_statistics64',['int',['unsigned int','int','void *','void *']]);
ObjC.bindFunction('sysctlbyname',['int',['char *','void *','void *','void *','unsigned long']]);
var host=$.mach_host_self();
// One host port for the app lifetime. Read Mach counters without spawning tools.
var previousCPU = null;
var totalPages = Number($.NSProcessInfo.processInfo.physicalMemory)/Number($.NSPageSize());
function counterWords(vm) {
  var dest = $.NSMutableData.dataWithLength(vm ? 256 : 16);
  // Mutable little-endian mach_msg_type_number_t (64 or 4 words).
  var count = $.NSMutableData.alloc.initWithBase64EncodedStringOptions(vm ? "QAAAAA==" : "BAAAAA==",0);
  var err = vm ? $.host_statistics64(host,4,dest.mutableBytes,count.mutableBytes) :
                 $.host_statistics(host,3,dest.mutableBytes,count.mutableBytes);
  if (err) return null;
  var encoded = ObjC.unwrap(dest.base64EncodedStringWithOptions(0));
  var alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  var value = 0, bits = 0, bytes = [], words = [];
  for (var i=0;i<encoded.length && encoded[i] !== "=";i++) {
    value = (value<<6) | alphabet.indexOf(encoded[i]);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits)&255);
    }
  }
  for (var j=0;j<bytes.length;j+=4)
    words.push(bytes[j]+256*bytes[j+1]+65536*bytes[j+2]+16777216*bytes[j+3]);
  return words;
}
function cpuLoad() {
  var now=counterWords(false), last=previousCPU;
  previousCPU=now;
  if (!now || !last) return null;
  var ticks=now.map(function(n,i){return (n-last[i])>>>0;});
  var total=ticks[0]+ticks[1]+ticks[2]+ticks[3];
  return total ? 100*(total-ticks[2])/total : null;
}
function memLoad() {
  var m=counterWords(true);
  // Anonymous + wired + compressed physical pages, excluding purgeable memory.
  return m && totalPages ? 100*(m[35]+m[3]+m[32]-m[22])/totalPages : null;
}
function gpuLoad() {
  var data=$.NSMutableData.dataWithLength(65536);
  var length=$.NSMutableData.alloc.initWithBase64EncodedStringOptions("AAABAAAAAAA=",0);
  if ($.sysctlbyname("kern.unixnu_disp_diag",data.mutableBytes,length.mutableBytes,null,0)) return null;
  var text=ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data,$.NSISOLatin1StringEncoding));
  var match=text.match(/\[gpu dcvs\][^\n]*?\bbusy=(\d+)%/);
  return match && Number(match[1])<=100 ? Number(match[1]) : null;
}
ObjC.import('IOKit');
function batteryWatts(){
 var service=$.IOServiceGetMatchingService(0,$.IOServiceMatching("IOPMPowerSource"));
 if(!service)return null;
 try {
   function number(k){
     var raw=$.IORegistryEntryCreateCFProperty(service,$(k),null,0);
     if(!raw||raw.isNil())return null;
     return Number(raw.intValue);
   }
   var v=number("Voltage"),a=number("InstantAmperage");
   if(a===null)a=number("Amperage");
   return v>0&&v<30000&&a!==null&&Math.abs(a)<50000?v*a/1000000:null;
 }finally{$.IOObjectRelease(service);}
}
var meters=["CPU","GPU","MEM","BAT"], readers=[cpuLoad,gpuLoad,memLoad];
// Current boot only. Times are Unix seconds. Archive completed minutes after 3 h.
var trend={recent:[],older:[],range:0,ma:1,lastSave:0,lastDraw:0,win:null,sizeKey:"",
 widths:[0,10,30,60],buttons:[],w:276,h:376,plotX:12,plotW:252,plotH:40,
 panSec:0,winSec:1800,maxPan:0,drag:null,lastTap:0,
 boot:0,token:"",file:"",ready:false};
function bootData(key){
 var d=$.NSMutableData.dataWithLength(64);
 var len=$.NSMutableData.alloc.initWithBase64EncodedStringOptions("QAAAAAAAAAA=",0);
 if($.sysctlbyname(key,d.mutableBytes,len.mutableBytes,null,0))return null;
 return d;
}
function initTrend(now){
 var t=trend;t.ready=true;t.boot=now;
 try{
  var raw=bootData("kern.boottime"),uuid=bootData("kern.bootsessionuuid");
  if(raw){
   var a=ObjC.unwrap(raw.base64EncodedStringWithOptions(0)),x=0,b=0,v=0,n=0;
   for(var i=0;n<4;i++){
    x=(x<<6)|"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".indexOf(a[i]);
    b+=6;if(b>=8){b-=8;v+=((x>>>b)&255)*Math.pow(256,n++);}
   }
   if(v>1000000000&&v<=now)t.boot=v;
  }
  t.token=uuid?ObjC.unwrap(uuid.base64EncodedStringWithOptions(0)):raw?String(t.boot):"";
  if(!t.token)return;
  var dir=ObjC.unwrap($.NSHomeDirectory())+"/Library/Application Support/DoubaoVoiceButton";
  var fm=$.NSFileManager.defaultManager;
  if(!fm.fileExistsAtPath(dir)&&!fm.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(dir,true,$(),null))return;
  t.file=dir+"/metrics-v1.json";
  if(!fm.fileExistsAtPath(t.file))return;
  var saved=JSON.parse(ObjC.unwrap($.NSString.stringWithContentsOfFileEncodingError(t.file,$.NSUTF8StringEncoding,null)));
  if(saved.token!==t.token)return;
  if(t.boot===now&&saved.boot>0&&saved.boot<=now)t.boot=saved.boot;
  var last=0;
  function good(row){
   if(!Array.isArray(row)||row.length!==5||typeof row[0]!=="number"||row[0]<=last||row[0]>now||
      !row.slice(1).every(function(y){return y===null||typeof y==="number"&&isFinite(y);}))return false;
   last=row[0];return true;
  }
  t.older=saved.older.filter(good);t.recent=saved.recent.filter(good);
 }catch(e){console.log("曲线历史读取失败 "+e);}
}
function saveTrend(){
 var t=trend;if(!t.file)return;
 try{
  var data=JSON.stringify({token:t.token,boot:t.boot,older:t.older,recent:t.recent});
  if(!$(data).writeToFileAtomicallyEncodingError(t.file,true,$.NSUTF8StringEncoding,null))throw Error("write");
  t.lastSave=Date.now()/1000;
 }catch(e){t.file="";console.log("曲线保存失败 "+e);}
}
function archiveTrend(t,now){
 var cutoff=Math.floor((now-10800)/60)*60,i=0,r=t.recent;
 while(i<r.length&&r[i][0]<cutoff){
  var end=(Math.floor(r[i][0]/60)+1)*60,first=i,row=[r[i][0]];
  while(i<r.length&&r[i][0]<end)i++;
  row[0]=(r[first][0]+r[i-1][0])/2;
  for(var k=1;k<=4;k++){
   var count=0,sum=0;
   for(var j=first;j<i;j++)if(r[j][k]!==null){sum+=r[j][k];count++;}
   row.push(count?Math.round(sum/count*100)/100:null);
  }
  t.older.push(row);
 }
 if(i)r.splice(0,i);
}
function logTrend(values){
 var t=trend,now=Math.floor(Date.now()/1000);
 if(!t.ready)initTrend(now);
 var r=t.recent;
 if(r.length&&now<=r[r.length-1][0])return;
 r.push([now].concat(values));
 archiveTrend(t,now);
 if(now-t.lastSave>=60)saveTrend();
 if(t.win&&t.win.isVisible&&now-t.lastDraw>=5)drawTrend();
}
// Rolling mean with a time window. Break the line after missing readings or sleep.
function trendSeries(rows,k,start,end,windowSec,oldCount,width){
 var result=[],sum=0,weight=0,left=0,prev=-Infinity,pen=false,lastX=-1;
 for(var i=0;i<rows.length;i++){
  var time=rows[i][0],v=rows[i][k];
  if(time<start-windowSec)continue;
  if(v===null||time-prev>(i<=oldCount&&oldCount>0?95:9)){
   left=i;sum=weight=0;pen=false;
  }
  prev=time;
  if(v===null){left=i+1;continue;}
  var w=i<oldCount?30:1;
  sum+=v*w;weight+=w;
  while(left<i&&rows[left][0]<=time-windowSec){
   var old=left<oldCount?30:1;
   if(rows[left][k]!==null){sum-=old*rows[left][k];weight-=old;}
   left++;
  }
  if(time<start)continue;
  if(time>end)break;
  var x=Math.round(width*(time-start)/Math.max(1,end-start)),y=sum/weight;
  if(pen&&lastX===x){
   var q=result[result.length-1];q[1]+=(y-q[1])/(++q[3]);
  }else result.push([x,y,!pen,1]);
  lastX=x;pen=true;
 }
 return result;
}
function trendTime(sec,days){
 var d=new Date(sec*1000);
 function two(n){return ("0"+n).slice(-2);}
 return (days?(d.getMonth()+1)+"/"+d.getDate()+" ":"")+two(d.getHours())+":"+two(d.getMinutes());
}
function trendValue(k,v){
 if(v===null)return "—";
 return k===4?(v>0?"+":"")+v.toFixed(1)+" W":Math.round(v)+"%";
}
function trendShape(root,x,y,w,h,rgb,alpha,thick){
 var l=$.CAShapeLayer.layer;
 l.setFrame($.NSMakeRect(x,y,w,h));
 l.setStrokeColor($.CGColorCreateGenericRGB(rgb[0],rgb[1],rgb[2],alpha));
 l.setFillColor($.CGColorCreateGenericRGB(0,0,0,0));l.setLineWidth(thick);
 l.setLineJoin("round");l.setLineCap("round");root.layer.addSublayer(l);return l;
}
function trendLine(layer,pts,lo,hi){
 var path=$.CGPathCreateMutable(),h=trend.plotH||40;
 for(var i=0;i<pts.length;i++){
  var p=pts[i],y=h*(p[1]-lo)/(hi-lo);
  if(p[2]){
   $.CGPathMoveToPoint(path,null,p[0],y);
   $.CGPathAddLineToPoint(path,null,p[0]+.15,y);
  }else $.CGPathAddLineToPoint(path,null,p[0],y);
 }
 layer.setPath(path);
}
// Use the native single-line height, including the system font's baseline spacing.
function trendLabel(root,str,cx,cy,w,size,tint,bold){
 var l=$.NSTextField.labelWithString(str||"00:00");
 l.setFont($.NSFont.systemFontOfSizeWeight(size,bold?$.NSFontWeightSemibold:$.NSFontWeightRegular));
 l.setTextColor(tint);
 // Native arm64 AppKit center = 1. JXA's legacy constant 2 means right here.
 l.cell.setUsesSingleLineMode(true);
 l.setAlignment(1);
 var h=Math.ceil(Number(l.intrinsicContentSize.height));
 l.setFrame($.NSMakeRect(cx-w/2,cy-h/2,w,h));
 if(!str)l.setStringValue("");
 root.addSubview(l);
 return l;
}
function buildTrend(){
 ObjC.import("QuartzCore");
 var t=trend,p=SIZE_PRESETS[state.sizeKey];
 t.w=p.width+p.cell;
 t.h=376;t.sizeKey=state.sizeKey;
 t.plotX=12;t.plotW=t.w-24;t.plotH=40;
 if(t.win)t.win.orderOut($());
 var frame=$.NSMakeRect(0,0,t.w,t.h),root=$.NSView.alloc.initWithFrame(frame);
 var win=$.DoubaoFloatingPanel.alloc.initWithContentRectStyleMaskBackingDefer(frame,128,$.NSBackingStoreBuffered,false);
 win.setFloatingPanel(true);win.setBecomesKeyOnlyIfNeeded(true);win.setHidesOnDeactivate(false);
 win.setOpaque(false);win.setBackgroundColor($.NSColor.clearColor);win.setHasShadow(true);
 win.setLevel($.NSStatusWindowLevel);win.setCollectionBehavior(1|16|256);
 root.setWantsLayer(true);root.layer.setCornerRadius(19);root.layer.setMasksToBounds(true);
 root.layer.setBackgroundColor($.CGColorCreateGenericRGB(.075,.09,.135,.99));
 root.layer.setBorderColor($.CGColorCreateGenericRGB(1,1,1,.2));root.layer.setBorderWidth(1);
 var white=$.NSColor.whiteColor,muted=color(.66,.71,.8,1);
 t.buttons=[];t.lines=[];t.dots=[];t.values=[];t.times=[];t.ranges=[];
 function row(labels,cy,h,fontSize,base){
  var gap=4,bw=(t.plotW-gap*(labels.length-1))/labels.length;
  labels.forEach(function(txt,i){
   var x=t.plotX+i*(bw+gap),y=cy-h/2;
   var b=rectBox(root,$.NSMakeRect(x,y,bw,h),7,color(1,1,1,.065));
   var l=trendLabel(root,txt,x+bw/2,cy,bw,fontSize,white,true);
   t.buttons.push({box:b,x:x,y:y,w:bw,h:h,idx:base+i,label:l});
  });
 }
 row(["30分","1小时","3小时","开机"],353,24,11,0);
 row(["原始","10秒","30秒","1分"],325,22,10.5,4);
 var colors=[[.48,.74,1],[.32,.88,.74],[.79,.66,1],[1,.61,.4]];
 var names=["CPU","GPU","内存","电池"];
 for(var i=0;i<4;i++){
  var y=246-i*62,c=colors[i],ink=color(c[0],c[1],c[2],1);
  var nm=trendLabel(root,names[i],t.plotX+18,y+49,38,11,ink,true);
  nm.setAlignment(0);
  var val=trendLabel(root,"—",t.plotX+78,y+49,72,12,white,true);
  val.setAlignment(0);
  t.values.push(val);
  var rng=trendLabel(root,i===3?"±W":"0–100%",t.w-t.plotX-42,y+49,84,9.5,muted,false);
  rng.setAlignment(2);
  t.ranges.push(rng);
  var grid=trendShape(root,t.plotX,y,t.plotW,t.plotH,[1,1,1],.105,.8),g=$.CGPathCreateMutable();
  for(var j=0;j<=4;j++){
   var gx=j*t.plotW/4;
   $.CGPathMoveToPoint(g,null,gx,0);$.CGPathAddLineToPoint(g,null,gx,t.plotH);
  }
  for(j=0;j<=2;j++){
   var gy=j*t.plotH/2;
   $.CGPathMoveToPoint(g,null,0,gy);$.CGPathAddLineToPoint(g,null,t.plotW,gy);
  }
  grid.setPath(g);
  t.lines.push(trendShape(root,t.plotX,y,t.plotW,t.plotH,c,1,1.6));
  t.dots.push(trendShape(root,t.plotX,y,t.plotW,t.plotH,c,1,4.5));
  if(i===3)t.zero=trendShape(root,t.plotX,y,t.plotW,t.plotH,[1,1,1],.36,.9);
 }
 var timeW=Math.floor(t.plotW/3);
 t.times.push(trendLabel(root,"",t.plotX+timeW/2,40,timeW,9.5,muted,false));
 t.times[0].setAlignment(0);
 t.times.push(trendLabel(root,"",t.w/2,40,timeW,9.5,muted,false));
 t.times.push(trendLabel(root,"",t.w-t.plotX-timeW/2,40,timeW,9.5,muted,false));
 t.times[2].setAlignment(2);
 t.note=trendLabel(root,"",t.w/2,18,t.plotW,9.5,muted,false);
 var touch=$.DoubaoTrendTouch.alloc.initWithFrame(frame);root.addSubview(touch);win.setContentView(root);
 t.touch=touch;t.root=root;t.win=win;
}
function drawTrend(){
 var t=trend,rows=t.older.concat(t.recent);
 if(!rows.length)return;
 var last=rows[rows.length-1],latest=last[0],earliest=rows[0][0];
 var span=t.range===3?Math.max(60,latest-Math.min(t.boot,earliest)):[1800,3600,10800][t.range];
 t.winSec=span;
 t.maxPan=Math.max(0,(latest-earliest)-span);
 if(t.panSec<0)t.panSec=0;
 if(t.panSec>t.maxPan)t.panSec=t.maxPan;
 var end=latest-t.panSec,start=end-span;
 t.lastDraw=latest;
 $.CATransaction.begin;$.CATransaction.setDisableActions(true);
 try{
  t.buttons.forEach(function(b){
   var active=b.idx===t.range||b.idx===t.ma+4;
   b.box.setFillColor(active?color(.16,.39,.88,1):color(1,1,1,.075));
  });
  var days=end-start>=86400;
  t.times[0].setStringValue(trendTime(start,days));
  t.times[1].setStringValue(trendTime(start+(end-start)/2,days));
  t.times[2].setStringValue(trendTime(end,days));
  if(t.panSec>1){
   t.note.setStringValue("← 历史回看 · 双击回实时");
  }else if(t.maxPan>0){
   t.note.setStringValue("左右拖动查看历史 · 实时");
  }else{
   t.note.setStringValue("始于 "+trendTime(earliest,true)+" · 2秒采样");
  }
  for(var k=1;k<=4;k++){
   var series=trendSeries(rows,k,start,end,t.widths[t.ma],t.older.length,t.plotW);
   var lo=0,hi=100;
   if(k===4){
    lo=-1;hi=1;
    series.forEach(function(p){lo=Math.min(lo,Math.floor(p[1]));hi=Math.max(hi,Math.ceil(p[1]));});
    t.ranges[3].setStringValue(lo+"..+"+hi+" W");
    trendLine(t.zero,[[0,0,true],[t.plotW,0,false]],lo,hi);
   }
   t.values[k-1].setStringValue(trendValue(k,last[k]));
   trendLine(t.lines[k-1],series,lo,hi);
   var showDot=t.panSec<=1&&series.length&&last[k]!==null;
   trendLine(t.dots[k-1],showDot?[[t.plotW,series[series.length-1][1],true]]:[],lo,hi);
  }
 }finally{$.CATransaction.commit;}
}
function closeTrend(){if(trend.win&&trend.win.isVisible)trend.win.orderOut($());}
function toggleTrend(){
 var t=trend;
 if(t.win&&t.win.isVisible){closeTrend();return;}
 if(state.isCapturing)return;
 hidePad();
 try{
  if(!t.win||t.sizeKey!==state.sizeKey)buildTrend();
  var f=state.panel.frame,v=state.panel.screen.visibleFrame;
  var above=f.origin.y+f.size.height+8,below=f.origin.y-t.h-8;
  var x=f.origin.x,y=above+t.h<=v.origin.y+v.size.height?above:below;
  if(y<v.origin.y&&above+t.h>v.origin.y+v.size.height){
   x=f.origin.x+f.size.width+t.w+8<=v.origin.x+v.size.width?f.origin.x+f.size.width+8:f.origin.x-t.w-8;
   y=f.origin.y+(f.size.height-t.h)/2;
  }
  x=Math.max(v.origin.x+4,Math.min(x,v.origin.x+v.size.width-t.w-4));
  y=Math.max(v.origin.y+4,Math.min(y,v.origin.y+v.size.height-t.h-4));
  t.win.setFrameOrigin($.NSMakePoint(x,y));drawTrend();t.win.orderFrontRegardless;
 }catch(e){closeTrend();quickAlert("无法打开性能趋势",String(e));}
}
function trendHit(pt){
 var b=trend.buttons;
 for(var i=0;i<b.length;i++)if(pt.x>=b[i].x&&pt.x<b[i].x+b[i].w&&pt.y>=b[i].y&&pt.y<b[i].y+b[i].h)return b[i].idx;
 return -1;
}
function registerTrend(){
 ObjC.registerSubclass({name:"DoubaoTrendTouch",superclass:"NSView",methods:{
  "acceptsFirstMouse:":function(e){return true;},
  "mouseDown:":function(e){
   var pt=e.locationInWindow;
   trend.down=trendHit(pt);
   trend.drag=trend.down<0?{x:pt.x,pan:trend.panSec,moved:false}:null;
  },
  "mouseDragged:":function(e){
   var d=trend.drag;
   if(!d||trend.maxPan<=0)return;
   var dx=Number(e.locationInWindow.x)-d.x;
   if(!d.moved&&Math.abs(dx)<4)return;
   d.moved=true;
   var next=d.pan+(dx/Math.max(1,trend.plotW))*trend.winSec;
   trend.panSec=Math.max(0,Math.min(trend.maxPan,next));
   drawTrend();
  },
  "mouseUp:":function(e){
   var pt=e.locationInWindow,d=trend.drag;
   trend.drag=null;
   if(d){
    if(!d.moved&&trend.panSec>0){
     var now=Date.now();
     if(now-(trend.lastTap||0)<380){trend.panSec=0;trend.lastTap=0;drawTrend();}
     else trend.lastTap=now;
    }
    return;
   }
   var a=trendHit(pt);
   if(a<0||a!==trend.down)return;
   if(a<4){trend.range=a;trend.panSec=0;}else trend.ma=a-4;
   drawTrend();
  },
  "scrollWheel:":function(e){
   if(trend.maxPan<=0)return;
   var dx=Number(e.scrollingDeltaX)*(e.hasPreciseScrollingDeltas?1:12);
   if(Math.abs(dx)<0.5)return;
   trend.panSec=Math.max(0,Math.min(trend.maxPan,trend.panSec+(dx/Math.max(1,trend.plotW))*trend.winSec));
   drawTrend();
  }
 }});
}

function refreshMeters() {
  var values=[null,null,null,null];
  var watts=null;
  try{watts=batteryWatts();}catch(e){}
  var n=watts===null?null:Math.round(watts*10)/10;
  values[3]=n;
  state.labels[3].setStringValue("BAT "+(n===null?"—":(n>0?"+":n<0?"−":"")+Math.abs(n).toFixed(1)+"W"));
  state.labels[3].setTextColor(n>0?color(.32,1,.59,1):n<0?color(1,.43,.44,1):$.NSColor.lightGrayColor);
  readers.forEach(function(read,i){
    var n=null;
    try { n=read(); } catch (e) {}
    var value=n===null || !isFinite(n) ? "—" : Math.round(Math.max(0,Math.min(100,n)))+"%";
    values[i]=value==="—"?null:parseInt(value,10);
    state.labels[i].setStringValue(meters[i]+" "+value);
  });
  try{logTrend(values);}catch(e){console.log("趋势更新失败 "+e);}
}
var SIZE_PRESETS = {
  small: {width:176,height:54,cell:46,font:9.5,iconSize:16,badgeSize:42},
  medium:{width:194,height:62,cell:52,font:10.5,iconSize:19,badgeSize:48},
  large: {width:216,height:68,cell:60,font:11.5,iconSize:22,badgeSize:54}
};
var DRAG_THRESHOLD = 8;

// Strong global references to prevent premature GC of Cocoa objects
var state = {
  initialized: false,
  labels: [],
  panel: null,
  rootView: null,
  bgBox: null,
  touchView: null,
  badgeBox: null,
  micImageView: null,
  keysImageView: null,

  statusItem: null,
  menu: null,
  actionHandler: null,
  uiTimer: null,
  keyPressTimer: null,
  shotDelayTimer: null,
  captureTimer: null,
  captureTask: null,
  captureMode: null,
  toolbarSeen: false,
  toolbarDeadline: 0,
  axPollTimer: null,

  isVoiceActive: false,
  keyPostedDown: false,
  activeHeldKeyCode: null,
  voiceStartTime: 0,
  pulseTick: 0,
  isCapturing: false,

  tapTarget: null,
  isDragging: false,
  dragStartMouse: null,
  dragStartOrigin: null,

  sizeKey: "large",
  padLayout: "grid",
  keyPreset: "auto",
  shotPreset: "area_file",
  detectedKeyCode: 58,
  axTrusted: false,

  menuItems: {}
};

function getDefaults() {
  return $.NSUserDefaults.standardUserDefaults;
}

function detectDoubaoShortcutKeyCode() {
  try {
    var home = ObjC.unwrap($.NSHomeDirectory());
    var path = home + "/Library/Application Support/DoubaoIme/.com.apple.xpc.activityd/com.apple.xpc.activity";
    var data = $.NSData.dataWithContentsOfFile(path);
    if (!data || data.isNil() || data.length < 32) return 58;

    var bytes = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSISOLatin1StringEncoding));
    var idx = bytes.indexOf("bplist00");
    var latestCode = null;

    while (idx !== -1) {
      if (idx >= 2) {
        var b0 = bytes.charCodeAt(idx - 1);
        var b1 = bytes.charCodeAt(idx - 2);
        var vlen = (b1 >= 128) ? ((b1 & 0x7f) | (b0 << 7)) : b0;
        if (vlen > 100 && idx + vlen <= data.length) {
          var sub = data.subdataWithRange($.NSMakeRange(idx, vlen));
          var dict = $.NSKeyedUnarchiver.unarchiveObjectWithData(sub);
          if (dict && !dict.isNil()) {
            var js = ObjC.deepUnwrap(dict);
            if (js && typeof js.asrLongPressShortcutKeyCode === "number" && js.asrLongPressShortcutKeyCode > 0) {
              latestCode = js.asrLongPressShortcutKeyCode;
            }
          }
        }
      }
      idx = bytes.indexOf("bplist00", idx + 8);
    }
    if (latestCode !== null) {
      state.detectedKeyCode = latestCode;
      return latestCode;
    }
  } catch (e) {
    // Fallback to Option (58)
  }
  return state.detectedKeyCode || 58;
}

function getEffectiveKeyCode() {
  if (state.keyPreset === "auto") {
    return detectDoubaoShortcutKeyCode();
  }
  var p = KEY_PRESETS[state.keyPreset];
  return (p && p.code !== null) ? p.code : 58;
}

function getEffectiveKeyShortLabel() {
  var code = getEffectiveKeyCode();
  return CODE_TO_SHORT_LABEL[code] || ("Key " + code);
}

function loadPreferences() {
  var d = getDefaults();
  loadExtras(d);
  var savedSize = ObjC.unwrap(d.stringForKey(DEFAULTS_PREFIX + "size"));
  if (savedSize && SIZE_PRESETS[savedSize]) {
    state.sizeKey = savedSize;
  }
  var savedKey = ObjC.unwrap(d.stringForKey(DEFAULTS_PREFIX + "keyPreset"));
  if (savedKey && KEY_PRESETS[savedKey]) {
    state.keyPreset = savedKey;
  }
  var savedShot = ObjC.unwrap(d.stringForKey(DEFAULTS_PREFIX + "shotPreset"));
  if (savedShot && SCREENSHOT_PRESETS[savedShot]) {
    state.shotPreset = savedShot;
  }
  var savedLayout = ObjC.unwrap(d.stringForKey(DEFAULTS_PREFIX + "padLayout"));
  if (savedLayout === "grid" || savedLayout === "fan") {
    state.padLayout = savedLayout;
  }
}

function savePreferences() {
  var d = getDefaults();
  d.setObjectForKey(state.sizeKey, DEFAULTS_PREFIX + "size");
  d.setObjectForKey(state.padLayout, DEFAULTS_PREFIX + "padLayout");
  d.setObjectForKey(state.keyPreset, DEFAULTS_PREFIX + "keyPreset");
  d.setObjectForKey(state.shotPreset, DEFAULTS_PREFIX + "shotPreset");
  d.synchronize;
}

function saveWindowPosition() {
  if (!state.panel) return;
  var frame = state.panel.frame;
  var d = getDefaults();
  d.setDoubleForKey(frame.origin.x, DEFAULTS_PREFIX + "posX");
  d.setDoubleForKey(frame.origin.y, DEFAULTS_PREFIX + "posY");
  d.setBoolForKey(true, DEFAULTS_PREFIX + "hasPos");
  d.synchronize;
}

function getDefaultOrigin(width, height) {
  var screen = $.NSScreen.mainScreen;
  if (!screen || screen.isNil()) {
    return { x: 100, y: 120 };
  }
  var vf = screen.visibleFrame;
  return {
    x: vf.origin.x + vf.size.width - width - 36,
    y: vf.origin.y + 84
  };
}

function clampOriginToVisibleScreens(x, y, width, height) {
  var screens = $.NSScreen.screens;
  var count = screens.count;
  var chosen = null;

  for (var i = 0; i < count; i++) {
    var scr = screens.objectAtIndex(i);
    var vf = scr.visibleFrame;
    var cx = x + width / 2;
    var cy = y + height / 2;
    if (cx >= vf.origin.x && cx <= vf.origin.x + vf.size.width &&
        cy >= vf.origin.y && cy <= vf.origin.y + vf.size.height) {
      chosen = vf;
      break;
    }
  }
  if (!chosen) {
    var mainScr = $.NSScreen.mainScreen;
    if (!mainScr || mainScr.isNil()) return { x: x, y: y };
    chosen = mainScr.visibleFrame;
  }

  var minX = chosen.origin.x + 8;
  var maxX = chosen.origin.x + chosen.size.width - width - 8;
  var minY = chosen.origin.y + 8;
  var maxY = chosen.origin.y + chosen.size.height - height - 8;

  return {
    x: Math.max(minX, Math.min(maxX, x)),
    y: Math.max(minY, Math.min(maxY, y))
  };
}

function checkLaunchPermissions(){
  // Read-only preflights, never request or reset grants from this check.
  var d=getDefaults();
  function query(name){
    try{
      ObjC.bindFunction(name,["bool",[]]);
      return $[name]()?"allowed":"not granted";
    }catch(err){return "unknown";}
  }
  var result=[String($.NSProcessInfo.processInfo.processIdentifier),
    state.axTrusted?"allowed":"not granted",
    query("CGPreflightPostEventAccess"),query("CGPreflightScreenCaptureAccess")];
  d.setObjectForKey(result.join("|"),DEFAULTS_PREFIX+"LaunchPermissionCheck");
}
function checkAccessibility(prompt) {
  var dict = $.NSDictionary.dictionaryWithObjectForKey(Boolean(prompt), "AXTrustedCheckOptionPrompt");
  var trusted = Boolean($.AXIsProcessTrustedWithOptions(dict));
  state.axTrusted = trusted;
  return trusted;
}

function openAccessibilitySettings() {
  var url = $.NSURL.URLWithString("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility");
  $.NSWorkspace.sharedWorkspace.openURL(url);
}

function getLoginItemService() {
  try {
    if (typeof $.SMAppService === "undefined" || !$.SMAppService) return null;
    var svc = $.SMAppService.mainAppService;
    if (!svc || svc.isNil()) return null;
    return svc;
  } catch (e) {
    return null;
  }
}

function getLoginItemStatus() {
  var svc = getLoginItemService();
  if (!svc) return -1;
  try {
    return Number(svc.status);
  } catch (e) {
    return -1;
  }
}

function openLoginItemsSettings() {
  try {
    if (typeof $.SMAppService !== "undefined" && $.SMAppService &&
        $.SMAppService.respondsToSelector("openSystemSettingsLoginItems")) {
      $.SMAppService.openSystemSettingsLoginItems;
      return;
    }
  } catch (e) {}
  var url = $.NSURL.URLWithString("x-apple.systempreferences:com.apple.LoginItems-Settings.extension");
  $.NSWorkspace.sharedWorkspace.openURL(url);
}

function toggleLaunchAtLogin() {
  var svc = getLoginItemService();
  if (!svc) {
    if (quickAlert(
      "无法自动配置开机自启",
      "当前系统不支持自动注册登录项，请前往「系统设置 → 通用 → 登录项与扩展」手动添加「触摸胶囊」。",
      "打开系统设置",
      "取消"
    )) {
      openLoginItemsSettings();
    }
    return;
  }

  var status = getLoginItemStatus();

  if (status === 1) {
    var unregErr = Ref();
    var unregOk = false;
    try {
      unregOk = Boolean(svc.unregisterAndReturnError(unregErr));
    } catch (e) {
      unregOk = false;
    }
    refreshMenuStates();
    if (!unregOk && getLoginItemStatus() === 1) {
      var uMsg = (unregErr[0] && !unregErr[0].isNil())
        ? ObjC.unwrap(unregErr[0].localizedDescription)
        : "系统拒绝了取消登录项的请求。";
      if (quickAlert(
        "未能关闭开机自启",
        uMsg + "\n\n你可以在「系统设置 → 通用 → 登录项与扩展」中手动移除「触摸胶囊」。",
        "打开系统设置",
        "好"
      )) {
        openLoginItemsSettings();
      }
    }
    return;
  }

  if (status === 2) {
    if (quickAlert(
      "需要在系统设置中允许开机自启",
      "「触摸胶囊」已加入登录项，但尚未获得系统允许。请点击「打开系统设置」，在「登录项与扩展」中允许「触摸胶囊」。",
      "打开系统设置",
      "稍后"
    )) {
      openLoginItemsSettings();
    }
    return;
  }

  var regErr = Ref();
  var regOk = false;
  try {
    regOk = Boolean(svc.registerAndReturnError(regErr));
  } catch (e) {
    regOk = false;
  }
  var newStatus = getLoginItemStatus();
  refreshMenuStates();

  if (newStatus === 1) {
    return;
  }

  if (newStatus === 2) {
    if (quickAlert(
      "需要在系统设置中允许开机自启",
      "系统要求确认开机自启权限。请点击「打开系统设置」，在「登录项与扩展」中允许「触摸胶囊」。",
      "打开系统设置",
      "稍后"
    )) {
      openLoginItemsSettings();
    }
    return;
  }

  if (!regOk) {
    var rMsg = (regErr[0] && !regErr[0].isNil())
      ? ObjC.unwrap(regErr[0].localizedDescription)
      : "请确认应用位于「应用程序」文件夹中，并在「系统设置 → 通用 → 登录项与扩展」中允许开机启动。";
    if (quickAlert(
      "未能开启开机自启",
      rMsg + "\n\n你也可以打开系统设置手动添加或允许「触摸胶囊」。",
      "打开系统设置",
      "好"
    )) {
      openLoginItemsSettings();
    }
  }
}

// Post authentic HID keyboard event (let macOS HID translate modifier flags natively)
function postShortcutKey(keyCode, isDown) {
  try {
    var src = $.CGEventSourceCreate($.kCGEventSourceStateHIDSystemState);
    var ev = $.CGEventCreateKeyboardEvent(src, keyCode, isDown);
    if (!ev) return false;
    $.CGEventPost($.kCGHIDEventTap, ev);
    return true;
  } catch (e) {
    return false;
  }
}

// Launch native capture without injecting any keyboard events.
function launchScreenshot(presetKey) {
  try {
    if (presetKey === "toolbar") {
      state.toolbarSeen = false;
      state.toolbarDeadline = Date.now()+5000;
      return $.NSWorkspace.sharedWorkspace.openURL(
        $.NSURL.fileURLWithPath("/System/Applications/Utilities/Screenshot.app"));
    }
    var args = presetKey === "area_clip" ? ["-i", "-c"] :
               presetKey === "full_file" ? ["-p"] : ["-i", "-p"];
    var task = $.NSTask.alloc.init;
    task.setLaunchPath("/usr/sbin/screencapture");
    task.setArguments($(args));
    task.launch;
    state.captureTask = task;
    return true;
  } catch (e) {
    console.log("启动截屏失败 " + e);
    return false;
  }
}

function makeSymbolImage(symbolName, pointSize, color) {
  var img = $.NSImage.imageWithSystemSymbolNameAccessibilityDescription(symbolName, $());
  if (!img || img.isNil()) return $();
  var cfgSize = $.NSImageSymbolConfiguration.configurationWithPointSizeWeight(pointSize, $.NSFontWeightSemibold);
  var cfgColor = $.NSImageSymbolConfiguration.configurationWithHierarchicalColor(color);
  return img.imageWithSymbolConfiguration(cfgSize.configurationByApplyingConfiguration(cfgColor));
}

function stopVoiceTimers() {
  if (state.uiTimer && !state.uiTimer.isNil()) {
    state.uiTimer.invalidate;
    state.uiTimer = null;
  }
  if (state.keyPressTimer && !state.keyPressTimer.isNil()) {
    state.keyPressTimer.invalidate;
    state.keyPressTimer = null;
  }
}

function updateStatusBarIcon() {
  if (!state.statusItem || state.statusItem.isNil()) return;
  var btn = state.statusItem.button;
  if (!btn || btn.isNil()) return;
  var symName = state.isVoiceActive ? "waveform.circle.fill" : "mic.fill";
  var img = $.NSImage.imageWithSystemSymbolNameAccessibilityDescription(symName, "TouchPill 触摸胶囊");
  if (img && !img.isNil()) {
    img.setTemplate(true);
    btn.setImage(img);
  }
}

function color(r,g,b,a) { return $.NSColor.colorWithSRGBRedGreenBlueAlpha(r,g,b,a); }

function updateVisualState() {
  if (!state.bgBox || !state.badgeBox) return;
  var p = SIZE_PRESETS[state.sizeKey];
  var recording = state.isVoiceActive;
  var pulse = Math.sin(state.pulseTick * Math.PI / 12);
  state.bgBox.setFillColor(color(0.085,0.10,0.145,0.96));
  state.bgBox.setBorderWidth(1);
  state.bgBox.setBorderColor(color(1,1,1,0.19));
  state.badgeBox.setFillColor(recording ? color(0.99,0.23,0.29,0.90 + pulse*0.10) :
    state.axTrusted ? color(0.16,0.40,0.96,1) : color(0.92,0.48,0.08,1));
  var symbol = recording ? "stop.fill" : "mic.fill";
  state.micImageView.setImage(makeSymbolImage(symbol, recording ? p.iconSize-3 : p.iconSize, $.NSColor.whiteColor));
  state.keysBox.setFillColor(state.isCapturing?color(.10,.66,.46,1):pad.window&&pad.window.isVisible?color(.17,.38,.87,1):color(1,1,1,.115));
  state.keysImageView.setImage(makeSymbolImage(state.isCapturing?"camera.fill":"circle.grid.2x2.fill",p.iconSize-2,$.NSColor.whiteColor));

}

function layoutSubviews(){
 var p=SIZE_PRESETS[state.sizeKey],w=p.width,h=p.height,d=p.badgeSize;
 var whole=$.NSMakeRect(0,0,w,h),start=buttonStart(p);
 state.rootView.setFrame(whole);state.bgBox.setFrame(whole);
 state.bgBox.setCornerRadius(Math.round(h*0.38));state.touchView.setFrame(whole);
 var inset=(h-d)/2;
 state.labels.forEach(function(l,i){
   l.setFont($.NSFont.monospacedDigitSystemFontOfSizeWeight(p.font,$.NSFontWeightSemibold));
   var line=Math.ceil(p.font+4);
   l.setFrame($.NSMakeRect(11,Math.round(h/2+(1.5-i)*(p.font+2)-line/2),start-10,line));
 });
 [state.badgeBox,state.keysBox].forEach(function(b,i){
   var r=$.NSMakeRect(start+(i+0.5)*p.cell-d/2,inset,d,d);
   b.setFrame(r);b.setCornerRadius(d/2);
   [state.micImageView,state.keysImageView][i].setFrame(r);
 });
 updateVisualState();
}
function buttonStart(p){return p.width-2*p.cell-4;}
function zone(x,p,y){
 var left=buttonStart(p);
 return x<left?"stats":x<left+p.cell?"voice":"keys";
}
function moveGesture(cur) {
  var dx = cur.x-state.dragStartMouse.x, dy = cur.y-state.dragStartMouse.y;
  if (!state.isDragging && dx*dx+dy*dy < DRAG_THRESHOLD*DRAG_THRESHOLD) return;
  if (!state.isDragging) {closeTrend();hidePad();}
  state.isDragging = true;
  var p = SIZE_PRESETS[state.sizeKey];
  var dest = clampOriginToVisibleScreens(state.dragStartOrigin.x+dx,state.dragStartOrigin.y+dy,p.width,p.height);
  state.panel.setFrameOrigin($.NSMakePoint(dest.x,dest.y));
}

var sourceCheck="require 'fiddle/import'\nmodule T\n extend Fiddle::Importer\n dlload '/System/Library/Frameworks/Carbon.framework/Carbon','/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation'\n extern 'void* TISCreateInputSourceList(void*,char)'\n extern 'void* TISCopyCurrentKeyboardInputSource()'\n extern 'void* TISGetInputSourceProperty(void*,void*)'\n extern 'long CFArrayGetCount(void*)'\n extern 'void* CFArrayGetValueAtIndex(void*,long)'\n extern 'char CFStringGetCString(void*,void*,long,int)'\n extern 'char CFBooleanGetValue(void*)'\n def self.prop(i,key)\n TISGetInputSourceProperty(i,Fiddle::Pointer.new(import_symbol(\"kTISProperty\"+key))[0,8].unpack1(\"Q\"))\n end\n def self.name(i)\n buf=' '*512\n CFStringGetCString(prop(i,'InputSourceID'),buf,512,0x8000100)\n buf.split(\"\\0\").first\n end\nend\nmodule T\n extern \"int TISSelectInputSource(void*)\"\nend\nid=\"com.bytedance.inputmethod.doubaoime.pinyin\"\ndef selected?(id)\n current=T.TISCopyCurrentKeyboardInputSource()\n current && !current.null? && T.name(current)==id\nend\ndef select_doubao(id)\nreturn true if selected?(id)\nlist=T.TISCreateInputSourceList(nil,1)\nT.CFArrayGetCount(list).times do |idx|\n source=T.CFArrayGetValueAtIndex(list,idx)\n next unless T.name(source)==id && T.CFBooleanGetValue(T.prop(source,\"InputSourceIsEnabled\"))==1\n return false unless T.TISSelectInputSource(source)==0\n sleep 0.25\n return selected?(id)\nend\nfalse\nend\nif ARGV.first==\"startup\"\n  # Recheck after Finder has restored the last session. No permanent input monitor.\n  select_doubao(id)\n  [2, 2, 4, 6].each do |pause|\n    sleep pause\n    exit 0 if select_doubao(id)\n  end\n  exit 4\nend\nexit(select_doubao(id) ? 0 : 4)\n";
ObjC.import("Security");
var fillService="com.local.DoubaoVoiceButton.manual-fill.v1";
function fillQuery(id){
  var q=$.NSMutableDictionary.alloc.init;
  q.setObjectForKey(ObjC.castRefToObject($.kSecClassGenericPassword),ObjC.castRefToObject($.kSecClass));
  q.setObjectForKey($(fillService),ObjC.castRefToObject($.kSecAttrService));
  if(id)q.setObjectForKey($(id),ObjC.castRefToObject($.kSecAttrAccount));
  return q;
}
var namePrefix="豆包语音按钮 · 密码 · ";
function sec(k){return ObjC.castRefToObject(k);}
function legacyList(){
 var q=fillQuery(null),out=Ref();
 q.setObjectForKey($(true),sec($.kSecReturnAttributes));
 q.setObjectForKey(sec($.kSecMatchLimitAll),sec($.kSecMatchLimit));
 var code=Number($.SecItemCopyMatching(q,out));
 if(code===-25300)return [];
 if(code){keychainProblem(code);return null;}
 var data=ObjC.castRefToObject(out[0]),items=[];
 for(var i=0;i<Number(data.count);i++){
  var row=data.objectAtIndex(i),id=ObjC.unwrap(row.objectForKey(sec($.kSecAttrAccount)));
  if(!id||!(id==="manual-fill"||/^slot-[a-f0-9-]{36}$/i.test(id)))continue;
  var label=ObjC.unwrap(row.objectForKey(sec($.kSecAttrLabel)))||"";
  items.push({id:id,name:label.indexOf(namePrefix)===0?label.slice(namePrefix.length):"默认密码"});
 }
 return items.sort(function(a,b){return a.name.localeCompare(b.name);});
}
function legacyRead(id){
  if(!id)return {status:-50};
  var q=fillQuery(id),out=Ref();
  q.setObjectForKey($(true),ObjC.castRefToObject($.kSecReturnData));
  q.setObjectForKey(ObjC.castRefToObject($.kSecMatchLimitOne),ObjC.castRefToObject($.kSecMatchLimit));
  var status=Number($.SecItemCopyMatching(q,out));
  if(status!==0)return {status:status};
  return {status:0,value:$.NSString.alloc.initWithDataEncoding(ObjC.castRefToObject(out[0]),$.NSUTF8StringEncoding)};
}

function vaultQuery(){
 var q=fillQuery("collection-v2");
 q.setObjectForKey($(fillService+".collection"),sec($.kSecAttrService));
 return q;
}
function loadCollection(){
 var q=vaultQuery(),r=Ref();
 q.setObjectForKey($(true),sec($.kSecReturnData));
 var status=Number($.SecItemCopyMatching(q,r));
 if(status)return {status:status};
 var d=sec(r[0]);
 var rows=$.NSPropertyListSerialization.propertyListWithDataOptionsFormatError(d,1,null,null);
 if(!rows||rows.isNil()||!rows.isKindOfClass($.NSMutableDictionary.class))return {status:-26275};
 return {status:0,rows:rows};
}
function persistCollection(rows,create){
 var data=$.NSPropertyListSerialization.dataWithPropertyListFormatOptionsError(rows,200,0,null);
 if(!data||data.isNil())return -26275;
 var q=vaultQuery(),update=$.NSMutableDictionary.alloc.init;
 update.setObjectForKey(data,sec($.kSecValueData));
 if(!create)return Number($.SecItemUpdate(q,update));
 q.addEntriesFromDictionary(update);
 q.setObjectForKey($("豆包语音按钮 · 常用序列"),sec($.kSecAttrLabel));
 return Number($.SecItemAdd(q,null));
}
function collectionRow(name,value){
 var row=$.NSMutableDictionary.alloc.init;
 row.setObjectForKey($(name),$("name"));row.setObjectForKey(value,$("value"));return row;
}
function markCollection(count){
 $.NSUserDefaults.standardUserDefaults.setObjectForKey($(String(count)),$("DoubaoCollectionImportedV2"));
}
function migrateCollection(){
 var old=legacyList();if(!old)return;
 var rows=$.NSMutableDictionary.alloc.init;
 for(var i=0;i<old.length;i++){
  var e=old[i],item=legacyRead(e.id);
  if(item.status!==0){keychainProblem(item.status);return;}
  rows.setObjectForKey(collectionRow(e.name,item.value),$(e.id));item.value=null;
 }
 var code=persistCollection(rows,true);
 if(code){keychainProblem(code);return;}
 var verify=loadCollection();
 if(verify.status!==0||!verify.rows.isEqualToDictionary(rows)){
   keychainProblem(verify.status||-26275);return;
 }
 markCollection(old.length);
 return verify;
}
function getCollection(){
 var result=loadCollection();
 if(result.status===0)return result;
 if(result.status===-25300&&!ObjC.unwrap($.NSUserDefaults.standardUserDefaults.stringForKey("DoubaoCollectionImportedV2")))return migrateCollection();
 keychainProblem(result.status);return null;
}
function initializeCollection(){
 if(ObjC.unwrap($.NSUserDefaults.standardUserDefaults.stringForKey("DoubaoCollectionImportedV2")))return;
 var c=getCollection();
 if(c)markCollection(Number(c.rows.count));
}
function listSecrets(){
 var c=getCollection();if(!c)return null;
 var keys=c.rows.allKeys,items=[];
 for(var i=0;i<Number(keys.count);i++){
   var id=keys.objectAtIndex(i),row=c.rows.objectForKey(id);
   items.push({id:ObjC.unwrap(id),name:ObjC.unwrap(row.objectForKey($("name")))});
 }
 return items.sort(function(a,b){return a.name.localeCompare(b.name);});
}
function saveEntry(id,name,value){
 var c=loadCollection();if(c.status!==0)return c.status;
 if(id){
   var prev=c.rows.objectForKey($(id));if(!prev||prev.isNil())return -25300;
   if(!value)value=prev.objectForKey($("value"));
 }else id="slot-"+ObjC.unwrap($.NSUUID.UUID.UUIDString);
 if(!value)return -50;
 c.rows.setObjectForKey(collectionRow(name,value),$(id));
 return persistCollection(c.rows,false);
}
function removeEntry(id){
 if(!id)return -50;
 var c=loadCollection();if(c.status!==0)return c.status;
 c.rows.removeObjectForKey($(id));return persistCollection(c.rows,false);
}
function readSecret(id){
 if(!id)return {status:-50};
 var c=loadCollection();if(c.status!==0)return c;
 var row=c.rows.objectForKey($(id));
 if(!row||row.isNil())return {status:-25300};
 return {status:0,value:row.objectForKey($("value"))};
}
function axAttr(el,name){
  var out=Ref();
  if(!el || Number($.AXUIElementCopyAttributeValue(el,$(name),out))!==0)return null;
  return ObjC.castRefToObject(out[0]);
}
function axText(el,name){
  var v=axAttr(el,name);
  return v?ObjC.unwrap(v):"";
}
function clearFill(){
 var list=pad.list;pad.list=null;
 if(list&&list.old){
   pad.choice=-1;
   pad.window.setFrameDisplay(list.old,false);
   pad.window.setContentView(pad.root);
 }
 pad.picker=null;
 if(pad.timeout){pad.timeout.invalidate;pad.timeout=null;}
}
function promptLabel(parent,str,x,y,w,size,tint){
 var l=$.NSTextField.labelWithString(str);
 l.setFont($.NSFont.systemFontOfSizeWeight(size,$.NSFontWeightSemibold));
 l.setAlignment($.NSTextAlignmentLeft);l.setTextColor(tint);
 l.setLineBreakMode($.NSLineBreakByTruncatingTail);
 var h=Math.ceil(l.intrinsicContentSize.height);
 var fit=Math.min(w,Math.ceil(l.intrinsicContentSize.width));l.setFrame($.NSMakeRect(x+(w-fit)/2,Math.round(y-h/2),Math.min(w,fit+12),h));parent.addSubview(l);return l;
}
var temporaryPaste=null;
function snapshotClipboard(pb){
 var version=Number(pb.changeCount),saved=$.NSMutableArray.alloc.init,items=pb.pasteboardItems;
 if(!items||items.isNil())throw Error("unavailable clipboard");
 var total=0;
 for(var i=0;i<Number(items.count);i++){
  var from=items.objectAtIndex(i),copy=$.NSPasteboardItem.alloc.init,types=from.types;
  for(var j=0;j<Number(types.count);j++){
   var type=types.objectAtIndex(j),data=from.dataForType(type);
   if(!data||data.isNil()||(total+=Number(data.length))>67108864||!copy.setDataForType(data,type))
    throw Error("cannot preserve clipboard");
  }
  saved.addObject(copy);
 }
 if(Number(pb.changeCount)!==version)throw Error("clipboard changed");
 return {board:pb,items:saved,version:version};
}
function finishPaste(){
 var pending=temporaryPaste;
 if(!pending)return;
 temporaryPaste=null;
 if(pending.timer)pending.timer.invalidate;
 var pb=pending.board;
 if(Number(pb.changeCount)!==pending.version)return;
 pb.prepareForNewContentsWithOptions($.NSPasteboardContentsCurrentHostOnly);
 if(Number(pending.items.count)>0&&!pb.writeObjects(pending.items))
   quickAlert("剪贴板未能恢复","临时序列已清除。");
}
function pasteSequence(t,value,pb){
 if(temporaryPaste||!sameApp(t)||!value||!Number(value.length))return;
 var keys=editEvents(edits[2]);if(!keys)return;
 var saved=snapshotClipboard(pb);
 var clip=$.NSPasteboardItem.alloc.init;
 if(!clip.setStringForType(value,$.NSPasteboardTypeString)||
    !clip.setDataForType($.NSData.data,$("org.nspasteboard.ConcealedType"))||
    !clip.setDataForType($.NSData.data,$("org.nspasteboard.TransientType")))throw Error("clipboard item");
 if(!sameApp(t)||saved.version!==Number(pb.changeCount))return;
 try{
  saved.version=Number(pb.prepareForNewContentsWithOptions($.NSPasteboardContentsCurrentHostOnly));
  temporaryPaste=saved;
  var ok=pb.writeObjects($.NSArray.arrayWithObject(clip));
  saved.version=Number(pb.changeCount);
  if(!ok||!sameApp(t)){finishPaste();return;}
  saved.timer=$.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(
    .75,state.actionHandler,"restorePaste:",$(),false);
  try{$.CGEventPostToPid(t.pid,keys[0]);}finally{$.CGEventPostToPid(t.pid,keys[1]);}
 }catch(err){finishPaste();throw err;}
}
function sameApp(t){
 return t&&t.pid>1&&t.pid!==Number($.NSProcessInfo.processInfo.processIdentifier)&&
    !state.isVoiceActive&&frontPID()===t.pid&&Number(t.app.processIdentifier)===t.pid&&!t.app.terminated;
}
function drawPicker(){
 var s=pad.list,f=state.panel.frame,vf=state.panel.screen.visibleFrame;
 var above=f.origin.y+f.size.height+7,up=vf.origin.y+vf.size.height-above-6,down=f.origin.y-vf.origin.y-13;
 var w=Math.min(320,pad.w),row=46,head=66,bottom=8;
 var available=Math.max(up,down),total=s.items.length*row;
 var h=Math.min(head+bottom+total,Math.floor(available)),y=up>=h?above:f.origin.y-h-7;
 var o=clampOriginToVisibleScreens(f.origin.x+f.size.width-w,y,w,h);
 s.old=pad.window.frame;s.w=w;s.h=h;s.row=row;s.top=h-head;s.height=h-head-bottom;s.max=total-s.height;s.offset=0;
 var frame=$.NSMakeRect(0,0,w,h),v=$.NSView.alloc.initWithFrame(frame);
 pad.picker=v;
 rectBox(v,frame,20,color(.085,.10,.145,.99));
 glyph(v,"gearshape",25,h-24,16,$.NSColor.whiteColor,"管理密码");
 var target=s.app?ObjC.unwrap(s.app.localizedName):"示例应用";
 promptLabel(v,"输入到 "+(target||("应用 "+s.pid)),48,h-22,w-96,15,$.NSColor.whiteColor);
 promptLabel(v,"点名称粘贴，密码会短暂进入剪贴板",10,h-48,w-20,12,color(1,.8,.45,1));

 glyph(v,"xmark",w-25,h-24,15,$.NSColor.whiteColor,"关闭");
 var clip=$.NSView.alloc.initWithFrame($.NSMakeRect(0,bottom,w,s.height));
 clip.setClipsToBounds(true);v.addSubview(clip);
 s.rows=$.NSView.alloc.initWithFrame($.NSMakeRect(0,-s.max,w,total));clip.addSubview(s.rows);
 s.items.forEach(function(item,i){
  var cy=total-(i+.5)*row;
  rectBox(s.rows,$.NSMakeRect(10,cy-21,w-20,42),12,color(1,1,1,.089));
  glyph(s.rows,"key",33,cy,16,color(1,.82,.4,1),"密码");
  var label=$.NSTextField.labelWithString(item.name);
  label.setTextColor($.NSColor.whiteColor);label.setAlignment($.NSTextAlignmentLeft);
  label.setFont($.NSFont.systemFontOfSizeWeight(14,$.NSFontWeightMedium));
  label.setLineBreakMode($.NSLineBreakByTruncatingMiddle);
  label.setFrame($.NSMakeRect(53,cy-10,w-76,20));s.rows.addSubview(label);
 });
 if(s.max>0){
  s.thumbH=Math.max(20,s.height*s.height/total);
  s.thumb=rectBox(v,$.NSMakeRect(w-6,s.top-s.thumbH,3,s.thumbH),1.5,color(.8,.83,1,.7));
 }
 v.addSubview($.DoubaoPadView.alloc.initWithFrame(frame));
 pad.window.setContentView(v);pad.window.setFrameDisplay($.NSMakeRect(o.x,o.y,w,h),true);
}
function scrollNames(offset){
 var s=pad.list;if(!s||!s.max)return;
 s.offset=Math.round(Math.max(0,Math.min(s.max,offset)));
 s.rows.setFrameOrigin($.NSMakePoint(0,s.offset-s.max));
 s.thumb.setFrameOrigin($.NSMakePoint(s.w-6,s.top-s.thumbH-(s.height-s.thumbH)*s.offset/s.max));
}
function pickerHit(pt){
 var s=pad.list;
 if(pt.x<0||pt.x>=s.w||pt.y<8||pt.y>=s.h)return -1;
 if(pt.y>=s.top)return pt.x<50?21:pt.x>=s.w-50?20:-1;
 if(pt.x<10||pt.x>s.w-10)return -1;
 return 30+Math.floor((s.top-pt.y+s.offset)/s.row);
}
function fillOnce(pid){
 if(state.isVoiceActive||frontPID()!==pid)return;
 var items=listSecrets();if(!items)return;
 if(!items.length){configureFill();return;}
 clearFill();
 pad.list={pid:pid,app:$.NSRunningApplication.runningApplicationWithProcessIdentifier(pid),items:items};
 drawPicker();
 pad.timeout=$.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(30,state.actionHandler,"expireFill:",$(),false);
}
function chooseEntry(choice){
 var s=pad.list;
 if(!s||choice===20||!sameApp(s)){clearFill();return;}
 if(choice===21){clearFill();configureFill();return;}
 var entry=s.items[choice-30];
 clearFill();if(!entry)return;
 var t={pid:s.pid,app:s.app,id:entry.id};
 hidePad();
 if(!sameApp(t)||temporaryPaste)return;
 try{
  var item=readSecret(t.id);
  if(item.status!==0){keychainProblem(item.status);return;}
  try{pasteSequence(t,item.value,$.NSPasteboard.generalPasteboard);}
  finally{item.value=null;}
 }catch(e){fillError("请检查剪贴板访问权限。剪贴板内容过大或无法备份时会取消粘贴。");}
}
function quickAlert(title,detail,primary,secondary){
  var app=$.NSApplication.sharedApplication;
  app.activateIgnoringOtherApps(true);
  var dialog=$.NSAlert.alloc.init;
  dialog.setMessageText(title);dialog.setInformativeText(detail);
  dialog.addButtonWithTitle(primary||"好");
  if(secondary)dialog.addButtonWithTitle(secondary);
  return Number(dialog.runModal)===1000;
}
function fillError(reason){hidePad();quickAlert("未填入密码",reason);}
function keychainProblem(code){
  quickAlert("钥匙串操作未完成","请确认钥匙串已解锁，并允许本应用访问。若合并被打断，请重新点钥匙图标重试。系统返回码 "+String(code)+"。");
}
function configureFill(){
 if(state.isVoiceActive)stopVoice();
 hidePad();
 $.NSApplication.sharedApplication.activateIgnoringOtherApps(true);
 var items=listSecrets();if(!items)return;
 if(!items.length){editEntry(null,items);return;}
 var dialog=$.NSAlert.alloc.init;
 dialog.setMessageText("管理密码");
 dialog.setInformativeText("选择要修改或删除的名称，也可以新增一条密码。");
 var menu=$.NSPopUpButton.alloc.initWithFramePullsDown($.NSMakeRect(0,0,320,34),false);
 items.forEach(function(x){menu.addItemWithTitle(x.name);});
 dialog.setAccessoryView(menu);
 ["编辑","新增","删除","取消"].forEach(function(s){dialog.addButtonWithTitle(s);});
 var result=Number(dialog.runModal),item=items[Number(menu.indexOfSelectedItem)];
 if(result===1001)editEntry(null,items);
 else if(item&&result===1000)editEntry(item,items);
 else if(item&&result===1002&&!quickAlert("删除「"+item.name+"」？","从常用序列中删除此项。合并前保留的旧钥匙串备份不受影响。","取消","删除")){
  var code=removeEntry(item.id);if(code)keychainProblem(code);
 }
}
function editEntry(item,items){
 var dialog=$.NSAlert.alloc.init;
 dialog.setMessageText(item?"编辑密码":"新增密码");
 dialog.setInformativeText((item?"仅改名时，请将两栏密码都留空。":"密码保存在本机钥匙串。")+"名称会公开显示。设备解锁后，能操作悬浮窗的人可将密码填到明文输入框。");
 var view=$.NSView.alloc.initWithFrame($.NSMakeRect(0,0,356,132));
 var name=$.NSTextField.alloc.initWithFrame($.NSMakeRect(0,92,356,32));
 var first=$.NSSecureTextField.alloc.initWithFrame($.NSMakeRect(0,50,356,32));
 var second=$.NSSecureTextField.alloc.initWithFrame($.NSMakeRect(0,8,356,32));
 name.setPlaceholderString("名称，例如「工作账号」");if(item)name.setStringValue(item.name);
 first.setPlaceholderString(item?"输入新密码（可留空）":"输入密码");second.setPlaceholderString("再次输入密码");
 [name,first,second].forEach(function(f){f.setFont($.NSFont.systemFontOfSize(16));view.addSubview(f);});
 name.setNextKeyView(first);first.setNextKeyView(second);
 dialog.setAccessoryView(view);dialog.addButtonWithTitle("保存");dialog.addButtonWithTitle("取消");
 dialog.window.setInitialFirstResponder(name);
 try{
  while(Number(dialog.runModal)===1000){
   var title=ObjC.unwrap(name.stringValue).trim(),has=Number(first.stringValue.length)>0;
   if(!title||title.length>24||/[\x00-\x1f]/.test(title)||items.some(function(e){return e!==item&&e.name===title;})){
    dialog.setInformativeText("请使用不重复的名称，长度为 1 到 24 个字符。");continue;
   }
   if((!has&&!item)||!first.stringValue.isEqualToString(second.stringValue)){
     dialog.setInformativeText("请在两栏输入相同的密码。");continue;
   }
   var code=saveEntry(item?item.id:null,title,has?first.stringValue:null);
   if(code)keychainProblem(code);return;
  }
 }finally{first.setStringValue("");second.setStringValue("");}
}
function quitFront(pid){
  if(state.isVoiceActive || pid<=1 || pid===Number($.NSProcessInfo.processInfo.processIdentifier) || frontPID()!==pid)return;
  hidePad();
  var pair=editEvents(["退出当前应用",12,0x100000]);
  if(!pair||frontPID()!==pid)return;
  try {$.CGEventPostToPid(pid,pair[0]);}
  finally {$.CGEventPostToPid(pid,pair[1]);}
}

var edits = [
  ["全选",0,0x100000,"selection.pin.in.out"],
  ["复制",8,0x100000,"doc.on.doc"],
  ["粘贴",9,0x100000,"doc.on.clipboard"],
  ["删除",51,0,"delete.left"],
  ["Shift + 回车",36,0x20000,"arrow.turn.down.left"],
  ["Control + 回车",36,0x40000,"return"]
];
function frontPID(){
  return Number($.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier);
}
function editEvents(action){
  // Set modifiers on the key down only. Always end with a clean key up.
  var down=$.CGEventCreateKeyboardEvent(null,action[1],true);
  var up=$.CGEventCreateKeyboardEvent(null,action[1],false);
  if (!down || !up) return null;
  $.CGEventSetFlags(down,action[2]);
  $.CGEventSetFlags(up,0);
  return [down,up];
}
function fireEdit(index){
  if (!edits[index] || frontPID()!==state.editPID) return;
  var action=edits[index];
  // Only the arrow down carries Shift. Never latch a system modifier.
  if(index>=6&&index<=9&&pad.selectPID===state.editPID)
    action=[action[0],action[1],0x20000];
  var events=editEvents(action);

  if (!events) return;
  if(index===3 && pad.deleting){
    try { $.CGEventPostToPid(state.editPID,events[0]); }
    finally { $.CGEventPostToPid(state.editPID,events[1]); }
    return;
  }
  try { $.CGEventPost($.kCGSessionEventTap,events[0]); }
  finally { $.CGEventPost($.kCGSessionEventTap,events[1]); }
}
function prepareDoubao(startup){
  var task=$.NSTask.alloc.init;
  task.setLaunchPath("/usr/bin/ruby");
  task.setArguments($(["--disable-gems","-e",sourceCheck,startup?"startup":"voice"]));
  task.launch;
  return task;
}
function waitVoice(){
  state.keyPressTimer=$.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(
    0.08,state.actionHandler,"onFireShortcutDown:",$(),false);
}
function voiceFailure(){
  stopVoice();
  var alert=$.NSAlert.alloc.init;
  alert.setMessageText("未能启动豆包语音");
  alert.setInformativeText("请确认已启用豆包拼音，点一下要输入的文本框，再点麦克风。");
  alert.runModal;
}
edits.push(["左",123,0],["右",124,0],["下",125,0],["上",126,0],["Tab",48,0,"arrow.right.to.line"],["回车",36,0,"return"],["Control + 空格",49,0x40000,"space"]);
var pad={buttons:[],view:null,window:null,held:false,choice:-1};
function rectBox(parent,r,radius,fill){
  var b=$.NSBox.alloc.initWithFrame(r);
  b.setBoxType($.NSBoxCustom);b.setBorderType($.NSNoBorder);
  b.setTitlePosition($.NSNoTitle); b.setCornerRadius(radius);
  b.setFillColor(fill);parent.addSubview(b);return b;
}
// Keep the originating editor active. Only start a local Glide installation,
// never a similarly named copy selected by Launch Services.
function glidePath(){
 var fm=$.NSFileManager.defaultManager;
 var paths=[ObjC.unwrap($.NSHomeDirectory())+"/Applications/Glide.app","/Applications/Glide.app"];
 for(var i=0;i<paths.length;i++){
   var path=paths[i];
   if(!fm.fileExistsAtPath(path))continue;
   var bundle=$.NSBundle.bundleWithPath(path);
   if(bundle&&!bundle.isNil()&&ObjC.unwrap(bundle.bundleIdentifier)==="local.glide.keyboard"&&
      fm.isExecutableFileAtPath(bundle.executablePath))return path;
 }
 return "";
}
// Directions run clockwise from north in AppKit screen coordinates.
// The press anchors the popup. Hit testing follows the displayed window.
var wheelDefaults=[
  edits[1], ["重做",6,0x120000,"arrow.uturn.forward"],
  edits[10], ["换行",36,0x20000,"arrow.turn.down.left"],
  edits[2], ["Esc",53,0,"escape"],
  ["撤销",6,0x100000,"arrow.uturn.backward"], ["全选",0,0x100000,"character.textbox"],
  ["分体键盘","keyboard",0,"keyboard"], ["截屏","shot",0,"camera"],
  ["回车",36,0,"return"], ["退格",51,0,"delete.left"],
  ["空格",49,0,"space"], ["剪切",7,0x100000,"scissors"],
  ["切输入法",49,0x40000,"globe"], ["查找",3,0x100000,"magnifyingglass"]
];
var forwardDelete=["前删",117,0,"delete.forward"];
var commands=wheelDefaults.concat([
  ["系统键盘","system",0,"keyboard"],["保存",1,0x100000,"square.and.arrow.down"],["新标签",17,0x100000,"plus.square"],
  ["左移",123,0,"arrow.left"],["右移",124,0,"arrow.right"],
  ["上移",126,0,"arrow.up"],["下移",125,0,"arrow.down"],
  ["行首",123,0x100000,"arrow.left.to.line"],["行尾",124,0x100000,"arrow.right.to.line"],
  forwardDelete,["停用","none",0,"minus.circle"]
]);
// Preserve numeric command IDs and the first 16 slot IDs across upgrades.
var extraOuter=[
  ["触摸板","track",0,"cursorarrow"],edits[5],forwardDelete,["⌃Q",12,0x40000,"control"],
  ["摇杆","stick",0,"move.3d"],["选字","select",0,"selection.pin.in.out"],
  ["⌘Q退出","quit",0,"power"],["填入密码","fill",0,"key"]
];
var defaultCommandIDs=wheelDefaults.map(function(a,i){return i;});
extraOuter.forEach(function(a){
  if(commands.indexOf(a)<0)commands.push(a);
  defaultCommandIDs.push(commands.indexOf(a));
  wheelDefaults.push(a);
});
function wheelStep(i){return i<16?(i%8)*2:(i-16)*2+1;}
function outerSlot(step){return (step%2?16:8)+Math.floor(step/2);}
var keyCodes={a:0,s:1,d:2,f:3,h:4,g:5,z:6,x:7,c:8,v:9,b:11,q:12,w:13,e:14,r:15,y:16,t:17,
  1:18,2:19,3:20,4:21,6:22,5:23,"=":24,9:25,7:26,"-":27,8:28,0:29,"]":30,o:31,u:32,
  "[":33,i:34,p:35,l:37,j:38,"'":39,k:40,";":41,"\\":42,",":43,"/":44,n:45,m:46,".":47,"`":50,
  Return:36,Tab:48,Space:49,Delete:51,Esc:53,Left:123,Right:124,Down:125,Up:126};
var wheelActions=wheelDefaults.slice();
var wheel={gesture:null,win:null,buttons:[],choice:null,bindings:{},menus:[]};
var fade={enabled:true,last:Date.now(),dim:false};
function setDim(on){
  if(!state.panel || fade.dim===on)return;
  fade.dim=on;
  state.panel.animator.setAlphaValue(on ? .42 : 1);
}
function wakePill(){fade.last=Date.now();setDim(false);}
function idleTick(){
  if(!fade.enabled || state.dragStartMouse || state.isVoiceActive || state.isCapturing ||
     board.visible || (pad.window && pad.window.isVisible) || (trend.win && trend.win.isVisible)){
    wakePill();return;
  }
  setDim(Date.now()-fade.last>=10000);
}
function resolveBinding(b,index){
  if(typeof b==="number" && commands[b])return commands[b];
  if(b && b.type==="key" && Object.prototype.hasOwnProperty.call(keyCodes,b.key) &&
     Number.isInteger(b.mods) && b.mods>=0 && b.mods<=15){
    var title=["⌘","⇧","⌥","⌃"].map(function(m,i){return b.mods&(1<<i)?m:"";}).join("")+b.key.toUpperCase();
    var flags=(b.mods&1?0x100000:0)|(b.mods&2?0x20000:0)|(b.mods&4?0x80000:0)|(b.mods&8?0x40000:0);
    return [title,keyCodes[b.key],flags,"command"];
  }
  if(b && b.type==="app" && typeof b.path==="string" && /^\/.*\.app$/.test(b.path))
    return [b.path.split("/").pop().slice(0,-4),"app",0,"app",b.path];
  return wheelDefaults[index];
}
function loadExtras(d){
  fade.enabled=!d.boolForKey(DEFAULTS_PREFIX+"noFade");
  board.split=!d.boolForKey(DEFAULTS_PREFIX+"joined");
  try{
    var obj=JSON.parse(ObjC.unwrap(d.stringForKey(DEFAULTS_PREFIX+"wheelSlots")));
    if(obj && typeof obj==="object" && !Array.isArray(obj))wheel.bindings=obj;
  }catch(e){}
  wheelActions=wheelDefaults.map(function(a,i){return resolveBinding(wheel.bindings[i],i);});
}
function bindSlot(index,b){
  if(index===-1)wheel.bindings={};else wheel.bindings[index]=b;
  getDefaults().setObjectForKey(JSON.stringify(wheel.bindings),DEFAULTS_PREFIX+"wheelSlots");
  loadExtras(getDefaults());
  closeWheel();wheel.win=null;wheel.choice=null;
  refreshBindings();
}
function chooseKey(index){
  var a=$.NSAlert.alloc.init;
  a.setMessageText("自定义组合键");
  a.setInformativeText("选择主键和修饰键。松开轮盘时发送一次。");
  a.addButtonWithTitle("保存");a.addButtonWithTitle("取消");
  var root=$.NSView.alloc.initWithFrame($.NSMakeRect(0,0,300,86));
  var picker=$.NSPopUpButton.alloc.initWithFramePullsDown($.NSMakeRect(0,48,300,32),false);
  var keys=Object.keys(keyCodes);
  keys.forEach(function(k){picker.addItemWithTitle(k.length===1?k.toUpperCase():k);});
  var old=wheel.bindings[index]||{};
  picker.selectItemAtIndex(Math.max(0,keys.indexOf(old.key)));
  root.addSubview(picker);
  var checks=["⌘","⇧","⌥","⌃"].map(function(label,i){
    var btn=$.NSButton.alloc.initWithFrame($.NSMakeRect(i*74,4,70,36));
    btn.setButtonType(3);btn.setTitle(label);btn.setState((old.mods||0)&(1<<i)?1:0);
    root.addSubview(btn);return btn;
  });
  a.setAccessoryView(root);$.NSApplication.sharedApplication.activateIgnoringOtherApps(true);
  if(Number(a.runModal)!==1000)return;
  var mods=0;checks.forEach(function(b,i){if(Number(b.state)===1)mods|=1<<i;});
  bindSlot(index,{type:"key",key:keys[Number(picker.indexOfSelectedItem)],mods:mods});
}
function chooseApp(index){
  var p=$.NSOpenPanel.openPanel;
  p.setAllowedFileTypes($(["app"]));p.setCanChooseDirectories(false);p.setAllowsMultipleSelection(false);
  p.setDirectoryURL($.NSURL.fileURLWithPath("/Applications"));
  $.NSApplication.sharedApplication.activateIgnoringOtherApps(true);
  if(Number(p.runModal)===1)bindSlot(index,{type:"app",path:ObjC.unwrap(p.URL.path)});
}
function refreshBindings(){
  wheel.menus.forEach(function(m,i){
    var direction=i>=16?["上偏右","右偏上","右偏下","下偏右","下偏左","左偏下","左偏上","上偏左"][i-16]:["↑ 上","↗ 右上","→ 右","↘ 右下","↓ 下","↙ 左下","← 左","↖ 左上"][i%8];
    m.item.setTitle(direction+"    "+wheelActions[i][0]);
    m.options.forEach(function(item,j){
      var b=wheel.bindings[i],selected=b==null?defaultCommandIDs[i]:typeof b==="number"?b:b.type==="key"?90:91;
      item.setState(Number(item.tag)%100===selected?1:0);
    });
  });
}
function buildBindings(parent){
  function entry(menu,title,tag){
    var item=$.NSMenuItem.alloc.initWithTitleActionKeyEquivalent(title,tag==null?"":"bindWheel:","");
    if(tag!=null){item.setTarget(state.actionHandler);item.setTag(tag);}
    menu.addItem(item);return item;
  }
  var top=$.NSMenu.alloc.initWithTitle("轮盘动作");parent.setSubmenu(top);
  ["内圈 · 短滑","外圈 · 长滑"].forEach(function(title,ring){
    var group=$.NSMenu.alloc.initWithTitle(title);
    entry(top,title).setSubmenu(group);
    for(var step=0;step<(ring?16:8);step++){
      var i=ring?outerSlot(step):step;
      var sub=$.NSMenu.alloc.initWithTitle("选择动作"),item=entry(group,"方向 "+i);
      item.setSubmenu(sub);
      var options=[entry(sub,"自定义组合键…",100*i+90),entry(sub,"打开应用…",100*i+91)];
      sub.addItem($.NSMenuItem.separatorItem);
      commands.forEach(function(a,j){options.push(entry(sub,a[0],100*i+j));});
      wheel.menus[i]={item:item,options:options};
    }
  });
  top.addItem($.NSMenuItem.separatorItem);entry(top,"恢复默认轮盘…",-1);
  refreshBindings();
}
function shortName(s,n){return s.length>n?s.slice(0,n-1)+"…":s;}
function wheelChoice(dx,dy,last){
  var r=Math.sqrt(dx*dx+dy*dy);
  if(r<24 || r>212)return -1;
  var outer=r>(last<0?114:last>=8?106:122);
  var count=outer?16:8,angle=Math.atan2(dx,dy)*count/(2*Math.PI);
  var sector=(Math.round(angle)+count)%count;
  if(last>=0 && (last>=8)===outer){
    var prev=outer?wheelStep(last):last;
    if(Math.abs((angle-prev+2.5*count)%count-count/2)<.58)return last;
  }
  return outer?outerSlot(sector):sector;

}
function wheelMode(distance,elapsed){
  if(distance<DRAG_THRESHOLD)return "pending";
  return elapsed>=500?"move":"wheel";
}
function buildWheel(){
  var frame=$.NSMakeRect(0,0,366,366);
  var w=$.DoubaoFloatingPanel.alloc.initWithContentRectStyleMaskBackingDefer(frame,128,$.NSBackingStoreBuffered,false);
  w.setFloatingPanel(true);w.setHidesOnDeactivate(false);w.setIgnoresMouseEvents(true);
  w.setOpaque(false);w.setBackgroundColor($.NSColor.clearColor);w.setHasShadow(true);
  w.setLevel($.NSStatusWindowLevel);w.setCollectionBehavior(1|16|256);
  var root=$.NSView.alloc.initWithFrame(frame);
  var bg=rectBox(root,frame,183,color(.065,.083,.133,.97));
  bg.setBorderType($.NSLineBorder);bg.setBorderWidth(1);bg.setBorderColor(color(1,1,1,.22));
  wheel.hitAreas=[];
  wheel.buttons=wheelActions.map(function(a,i){
    var radius=i<8?83:148,angle=wheelStep(i)*Math.PI/8;
    var x=183+radius*Math.sin(angle),y=183+radius*Math.cos(angle);
    var size=52;
    wheel.hitAreas.push({x:x-183,y:y-183,r:size/2});
    var b=rectBox(root,$.NSMakeRect(x-size/2,y-size/2,size,size),size/2,color(1,1,1,.09));
    glyph(root,a[3],x,y+8,17,a[1]==="quit"?color(1,.38,.38,1):$.NSColor.whiteColor,a[0]);
    trendLabel(root,a===edits[5]?"⌃↩":shortName(a[0],4),x,y-11,52,11,$.NSColor.whiteColor,true);
    return b;
  });
  wheel.title=trendLabel(root,"取消",183,193,94,16,$.NSColor.whiteColor,true);
  wheel.hint=trendLabel(root,"向外滑动",183,171,96,11,color(.70,.79,.96,1),false);
  w.setContentView(root);wheel.win=w;
}
function wheelDeleteAction(a){
  return a && (a[1]===51 || a[1]===117) && a[2]===0;
}
function stopWheelDelete(g){
  if(g && g.deleteTimer){g.deleteTimer.invalidate;g.deleteTimer=null;}
}
function cancelWheelGesture(g){
  stopWheelDelete(g);
  g.mode="cancel";
  if(wheel.win)wheel.win.orderOut($());
}
function armWheelDelete(g){
  g.upCount=releaseCount();
  g.deleteTimer=$.NSTimer.timerWithTimeIntervalTargetSelectorUserInfoRepeats(
    .095,state.actionHandler,"onWheelDelete:",$(),true);
  g.deleteTimer.setFireDate($.NSDate.dateWithTimeIntervalSinceNow(.38));
  $.NSRunLoop.mainRunLoop.addTimerForMode(g.deleteTimer,$.NSRunLoopCommonModes);
}
function tickWheelDelete(timer){
  var g=wheel.gesture;
  if(!g || !g.deleteTimer || !g.deleteTimer.isEqual(timer)){timer.invalidate;return;}
  var up=releaseCount(),a=wheelActions[g.index];
  if(g.mode!=="wheel" || !wheelDeleteAction(a) || !wheel.win.isVisible ||
     !wheelAllowed() || g.pid<=1 || g.pid!==frontPID() || Date.now()-g.since>=12000 ||
     (up!==null && g.upCount!==null && up!==g.upCount) || !contactIsDown()){
    cancelWheelGesture(g);return;
  }
  if(!checkAccessibility(false)){stopWheelDelete(g);return;}
  if(!g.repeated){
    g.repeated=true;
    wheel.buttons[g.index].setFillColor(color(.88,.23,.24,1));
    wheel.hintText="连续删除 · 松开停";
    wheel.hint.setStringValue(wheel.hintText);
  }
  sendWheelKey(g.pid,a);
}
function displayedWheelChoice(dx,dy,last){
  // A direct hit wins even in the hysteresis band between adjacent sectors.
  for(var i=0;i<wheel.hitAreas.length;i++){
    var b=wheel.hitAreas[i],x=dx-b.x,y=dy-b.y;
    if(x*x+y*y<=b.r*b.r)return i;
  }
  return wheelChoice(dx,dy,last);
}
function previewWheel(g,point){
  if(!wheel.win)buildWheel();
  if(!wheel.win.isVisible){
    var v=state.panel.screen.visibleFrame;
    var x=Math.max(v.origin.x+6,Math.min(g.x-183,v.origin.x+v.size.width-372));
    var y=Math.max(v.origin.y+6,Math.min(g.y-183,v.origin.y+v.size.height-372));
    wheel.win.setFrameOrigin($.NSMakePoint(x,y));
    wheel.win.orderFrontRegardless;
  }
  var frame=wheel.win.frame;
  var dx=point.x-frame.origin.x-frame.size.width/2;
  var dy=point.y-frame.origin.y-frame.size.height/2;
  var next=displayedWheelChoice(dx,dy,g.index);
  if(next!==g.index){
    stopWheelDelete(g);
    // Once a repeat has fired, sliding off must not commit a neighbouring action.
    if(g.repeated){cancelWheelGesture(g);return;}
    g.since=Date.now();
    if(g===wheel.gesture && wheelDeleteAction(wheelActions[next]))armWheelDelete(g);
  }
  g.index=next;
  var hint=g.index<0?(dx*dx+dy*dy>212*212?"已超出范围":"向外滑动"):(wheelActions[g.index][1]==="none"?"已停用":(g.index<8?"内圈":"外圈")+" · 松开执行");
  if(wheelDeleteAction(wheelActions[g.index]))hint=g.repeated?"连续删除 · 松开停":"停留可连续删除";
  if(g.index>=0 && wheelActions[g.index][1]==="quit")hint="停留 0.5 秒松开";
  if(wheel.choice===g.index && wheel.hintText===hint)return;
  if(wheel.choice>=0 && wheel.choice!==null)wheel.buttons[wheel.choice].setFillColor(color(1,1,1,.09));
  if(g.index>=0)wheel.buttons[g.index].setFillColor(g.index<8?color(.16,.40,.96,1):color(.015,.52,.44,1));
  wheel.title.setStringValue(g.index<0?"取消":(wheelActions[g.index]===edits[5]?"⌃ 回车":shortName(wheelActions[g.index][0],5)));
  wheel.hint.setStringValue(hint);
  wheel.choice=g.index;wheel.hintText=hint;
}
function closeWheel(){
  stopWheelDelete(wheel.gesture);
  wheel.gesture=null;
  if(wheel.win && wheel.win.isVisible)wheel.win.orderOut($());
}
function updateGesture(cur,time){
  var g=wheel.gesture;
  if(!g){moveGesture(cur);return;}
  var dx=cur.x-g.x,dy=cur.y-g.y;
  if(g.mode==="pending")g.mode=wheelMode(Math.sqrt(dx*dx+dy*dy),time-g.time);
  if(g.mode==="move"){moveGesture(cur);return;}
  if(g.mode==="wheel"){
    if(g.pid!==frontPID()){cancelWheelGesture(g);return;}
    previewWheel(g,cur);
  }
}
function wheelAllowed(){
  return !state.isVoiceActive && !state.isCapturing && !temporaryPaste && !pad.list;
}
function commitWheel(g){
  if(g.repeated || g.mode!=="wheel" || g.index<0 || !wheelAllowed() || g.pid<=1 || g.pid!==frontPID())return;
  var a=wheelActions[g.index];
  if(a[1]==="keyboard"){openSplitBoard();return;}
  if(a[1]==="shot"){triggerScreenshot();return;}
  if(a[1]==="none" || (a[1]==="quit" && !(Date.now()-g.since>=500)))return;
  if(!checkAccessibility(false)){checkAccessibility(true);openAccessibilitySettings();return;}
  if(a[1]==="system"){showSystemKeyboard();return;}
  if(a[1]==="quit"){quitFront(g.pid);return;}
  if(a[1]==="stick" || a[1]==="select"){
    showStick(g.pid,a[1]==="select");return;
  }
  if(a[1]==="track" || a[1]==="fill"){
    hidePad();showShortcuts();
    if(frontPID()!==g.pid || !pad.window || !pad.window.isVisible){hidePad();return;}
    if(a[1]==="track")openTrack();
    if(a[1]==="fill")fillOnce(g.pid);
    return;
  }

  if(a[1]==="app"){
    if(!$.NSFileManager.defaultManager.fileExistsAtPath(a[4]) ||
       !$.NSWorkspace.sharedWorkspace.openURL($.NSURL.fileURLWithPath(a[4])))
      quickAlert("无法打开应用","请重新选择轮盘绑定的应用。");
    return;
  }
  if(typeof a[1]!=="number")return;
  sendWheelKey(g.pid,a);
}
function sendWheelKey(pid,a){
  var pair=editEvents(a);
  if(!pair || pid!==frontPID())return;
  try{$.CGEventPostToPid(pid,pair[0]);}
  finally{$.CGEventPostToPid(pid,pair[1]);}
}

// Separate nonactivating panels leave the document touchable in the middle.
var board={visible:false,split:true,panels:[],shift:false,cmd:false,press:null};
function currentBoardGeometry(){
  var screen=state.panel.screen;
  var dock=getDefaults().persistentDomainForName("com.apple.dock");
  var size=64,edge="bottom";
  if(dock && !dock.isNil()){
    size=Number(ObjC.unwrap(dock.objectForKey("tilesize")))||64;
    edge=ObjC.unwrap(dock.objectForKey("orientation"))||edge;
  }
  // A hidden Dock does not reduce visibleFrame. Reserve the icon plus
  // shelf padding and the screen margin, without doubling a visible Dock.
  return boardGeometry(screen.visibleFrame,board.split,screen.frame,edge==="bottom"?size+20:0);
}
function boardGeometry(v,split,full,dockHeight){
  full=full||v;
  var w=v.size.width,margin=8;
  var bottom=v.origin.y-full.origin.y;
  var inset=bottom>4?bottom:Math.max(bottom,dockHeight||0);
  var y=full.origin.y+inset+margin,h=v.origin.y+v.size.height-y;
  // Scale the horizontal geometry only. Rotation must not change split mode.
  var gap=split;
  var base=Math.floor(Math.min(414,(w-2*margin)/2));
  var half=Math.round(base*.8);
  var row=Math.floor(Math.min(60,(h-60)/7,base/5.6));
  var left=v.origin.x+(gap?margin:Math.floor(w/2)-half);
  return {half:half,row:row,h:row*5+16,x:left,
    right:gap?v.origin.x+w-half-margin:left+half,y:y,gap:gap};
}
var boardRows=[
  ["1 2 3 4 5","6 7 8 9 0"],
  ["q w e r t","y u i o p"],
  ["a s d f g","h j k l ;"],
  ["⇧ z x c v","b n m . ⌫"],
  ["中/英 ⌘ 空格 ,","/ 空格 ↩ 收起"]
];
var specialCodes={"中/英":49,"空格":49,"⌫":51,"↩":36};
function boardPaint(){
  board.panels.forEach(function(p){
    p.keys.forEach(function(k){
      var active=(k.name==="⇧" && board.shift)||(k.name==="⌘" && board.cmd)|| (board.press && board.press.key===k);
      if(k.active!==!!active){k.box.setFillColor(active?color(.16,.4,.96,1):k.fill);k.active=!!active;}
      var label=k.name;
      if(k.name==="空格" && board.press && board.press.key===k && board.press.cursor)label="↔  光标  ↕";
      else if(board.shift){
        var pos="1234567890;,./".indexOf(label);
        label=pos>=0?'!@#$%^&*():<>?'[pos]:label.toUpperCase();
      }
      if(k.text!==label){k.label.setStringValue(label);k.text=label;}
    });
  });
}
function makeHalf(g,side){
  var rect=$.NSMakeRect(0,0,g.half,g.h);
  var w=$.DoubaoFloatingPanel.alloc.initWithContentRectStyleMaskBackingDefer(rect,128,$.NSBackingStoreBuffered,false);
  w.setFloatingPanel(true);w.setBecomesKeyOnlyIfNeeded(true);w.setHidesOnDeactivate(false);
  w.setOpaque(false);w.setBackgroundColor(color(0,0,0,.005));w.setHasShadow(true);
  w.setLevel($.NSStatusWindowLevel);w.setCollectionBehavior(1|16|256);
  var root=$.NSView.alloc.initWithFrame(rect),keys=[];
  var bg=rectBox(root,rect,20,color(.066,.084,.13,.98));
  bg.setBorderType($.NSLineBorder);bg.setBorderColor(color(1,1,1,.19));bg.setBorderWidth(1);
  var inset=6.4,padding=2.4;
  boardRows.forEach(function(pair,r){
    var names=pair[side].split(" "),unit=(g.half-2*inset)/5,x=inset,y=g.h-8-(r+1)*g.row;
    names.forEach(function(name){
      var width=unit*(name==="空格"?2:1);
      var fill=name==="↩"?color(.13,.33,.76,1):name.length>1||"⌘⇧⌫".indexOf(name)>=0?color(.14,.19,.28,1):color(.23,.27,.36,1);
      var box=rectBox(root,$.NSMakeRect(x+padding,y+3,width-2*padding,g.row-6),10,fill);
      var label=trendLabel(root,name,x+width/2,y+g.row/2,width-2*padding,name.length>1?14:20,$.NSColor.whiteColor,false);
      keys.push({name:name,box:box,label:label,fill:fill,x:x,y:y,w:width,h:g.row});
      x+=width;
    });
  });
  var view=$.PillKeyboardView.alloc.initWithFrame(rect);
  root.addSubview(view);w.setContentView(root);
  w.setFrameOrigin($.NSMakePoint(side?g.right:g.x,g.y));
  return {win:w,keys:keys};
}
function closeBoard(){
  endBoardPress();board.visible=false;board.shift=board.cmd=false;
  board.panels.forEach(function(p){p.win.orderOut($());});
  if(board.origin && state.panel){
    state.panel.setFrameOrigin(board.origin);board.origin=null;
  }
}
function layoutBoard(){
  var g=currentBoardGeometry(),signature=JSON.stringify(g);
  if(board.signature!==signature){
    endBoardPress();
    board.panels.forEach(function(p){p.win.orderOut($());});
    board.panels=[makeHalf(g,0),makeHalf(g,1)];board.signature=signature;
  }
  var f=state.panel.frame;
  if(f.origin.y<g.y+g.h+8){
    if(!board.origin)board.origin=f.origin;
    state.panel.setFrameOrigin($.NSMakePoint(f.origin.x,g.y+g.h+8));
  }
  boardPaint();
  board.panels.forEach(function(p,i){
    p.win.setFrameOrigin($.NSMakePoint(i?g.right:g.x,g.y));
    p.win.orderFrontRegardless;
  });
}
function showKeyboard(){
  wakePill();
  if(board.visible){closeBoard();return;}
  if(!wheelAllowed())return;
  if(!checkAccessibility(false)){checkAccessibility(true);openAccessibilitySettings();return;}
  hidePad();board.visible=true;
  try{layoutBoard();}catch(e){closeBoard();quickAlert("无法打开键盘",String(e));}
}
function sendToEditor(pid,code,flags){
  if(pid<=1 || !wheelAllowed() || pid!==frontPID())return false;
  var pair=editEvents(["",code,flags]);
  if(!pair)return false;
  try{$.CGEventPost($.kCGSessionEventTap,pair[0]);}
  finally{$.CGEventPost($.kCGSessionEventTap,pair[1]);}
  return true;
}
function pressBoardKey(name,pid){
  if(name==="收起"){closeBoard();return;}
  if(name==="⇧"){board.shift=!board.shift;return;}
  if(name==="⌘"){board.cmd=!board.cmd;return;}
  var code=name in specialCodes?specialCodes[name]:keyCodes[name];
  var flags=name==="中/英"?0x40000:(board.shift?0x20000:0)|(board.cmd?0x100000:0);
  board.shift=board.cmd=false;
  if(code!==undefined)sendToEditor(pid,code,flags);
}
function boardHit(side,pt){
  var keys=board.panels[side].keys;
  for(var i=0;i<keys.length;i++){
    var k=keys[i];
    if(pt.x>=k.x && pt.x<k.x+k.w && pt.y>=k.y && pt.y<k.y+k.h)return k;
  }
  return null;
}
function cursorSteps(p,pt,time){
  var dx=pt.x-p.x,dy=pt.y-p.y;
  if(!p.cursor){
    if(time-p.time<340 || Math.max(Math.abs(dx),Math.abs(dy))<9)return [];
    p.cursor=true;
  }
  var horizontal=Math.abs(dx)/14>=Math.abs(dy)/24;
  var steps=Math.trunc(horizontal?dx/14:dy/24);
  if(!steps)return [];
  var key=horizontal?(steps>0?124:123):(steps>0?126:125);
  if(horizontal){p.x+=steps*14;p.y=pt.y;}else{p.y+=steps*24;p.x=pt.x;}
  return Array(Math.min(Math.abs(steps),12)).fill(key);
}
function endBoardPress(){
  var p=board.press;
  board.press=null;
  if(p && p.timer){p.timer.invalidate;p.timer=null;}
}
function startBoardDelete(p){
  // Modified backspace (especially Command-Delete) must remain single-shot.
  if(!p || p.key.name!=="⌫" || board.cmd || board.shift)return;
  p.started=padClock();
  p.upCount=releaseCount();
  p.timer=$.NSTimer.timerWithTimeIntervalTargetSelectorUserInfoRepeats(
    .095,state.actionHandler,"onBoardDelete:",$(),true);
  p.timer.setFireDate($.NSDate.dateWithTimeIntervalSinceNow(.38));
  $.NSRunLoop.mainRunLoop.addTimerForMode(p.timer,$.NSRunLoopCommonModes);
}
function tickBoardDelete(timer){
  var p=board.press;
  if(!p || !p.timer || !p.timer.isEqual(timer)){timer.invalidate;return;}
  var up=releaseCount();
  if(!board.visible || !board.panels[p.side].win.isVisible || !wheelAllowed() ||
     p.pid!==frontPID() || padClock()-p.started>=12000 ||
     (up!==null && p.upCount!==null && up!==p.upCount)){
    endBoardPress();boardPaint();return;
  }
  if(!contactIsDown()){
    timer.invalidate;p.timer=null;
    if(p.repeated){endBoardPress();boardPaint();}
    return;
  }
  p.repeated=true;
  if(!sendToEditor(p.pid,specialCodes["⌫"],0)){endBoardPress();boardPaint();}
}
function boardDrag(pt,time){
  var p=board.press;if(!p)return;
  if(p.pid!==frontPID() || (p.key.name==="⌫" && boardHit(p.side,pt)!==p.key)){endBoardPress();boardPaint();return;}
  if(p.key.name!=="空格")return;
  var was=p.cursor;
  var steps=cursorSteps(p,pt,time);
  if(was!==p.cursor){board.shift=board.cmd=false;boardPaint();}
  steps.forEach(function(code){sendToEditor(p.pid,code,0);});
}
function registerBoard(){
  ObjC.registerSubclass({name:"PillKeyboardView",superclass:"NSView",methods:{
    "acceptsFirstMouse:":function(e){return true;},
    "mouseDown:":function(e){
      wakePill();
      var pt=this.convertPointFromView(e.locationInWindow,$()),side=boardSide(this);
      var key=boardHit(side,pt),pid=frontPID();
      if(board.modPID!==pid){board.shift=board.cmd=false;board.modPID=pid;}
      endBoardPress();
      board.press=key?{key:key,pid:pid,side:side,x:pt.x,y:pt.y,time:Number(e.timestamp)*1000,cursor:false}:null;
      startBoardDelete(board.press);
      boardPaint();
    },
    "mouseDragged:":function(e){
      boardDrag(this.convertPointFromView(e.locationInWindow,$()),Number(e.timestamp)*1000);
    },
    "mouseUp:":function(e){
      var pt=this.convertPointFromView(e.locationInWindow,$());
      boardDrag(pt,Number(e.timestamp)*1000);
      var p=board.press;endBoardPress();
      if(p && !p.repeated && !p.cursor && p.side===boardSide(this) && p.key===boardHit(p.side,pt) && p.pid===frontPID())
        pressBoardKey(p.key.name,p.pid);
      if(board.visible)boardPaint();
    }
  }});
}

function boardSide(view){
  return Number(view.window.windowNumber)===Number(board.panels[0].win.windowNumber)?0:1;
}
// SplitBoard owns its own PostEvent permission and stays installed across pill upgrades.
function launchSplitBoard(){
  var path="/Applications/分体键盘.app";
  var bundle=$.NSBundle.bundleWithPath(path);
  if(!bundle || bundle.isNil() || ObjC.unwrap(bundle.bundleIdentifier)!=="local.unixnu.SplitBoard" ||
     !$.NSFileManager.defaultManager.isExecutableFileAtPath(bundle.executablePath))return false;
  // Launch Services delivers reopen to a hidden instance. Keep the editor active.
  var task=$.NSTask.alloc.init;
  task.setLaunchPath("/usr/bin/open");
  task.setArguments($(["-g",path]));
  task.launch;
  task.waitUntilExit;
  return Number(task.terminationStatus)===0;
}
// The keyboard can also hide itself. Check its two panels on every tap.
function hasBoardPanels(rows,pid){
  var panels=rows.filter(function(w){
    return Number(w.kCGWindowOwnerPID)===pid && Number(w.kCGWindowLayer)===Number($.NSStatusWindowLevel);
  });
  return panels.some(function(w,i){
    var a=w.kCGWindowBounds;
    return panels.slice(i+1).some(function(other){
      var b=other.kCGWindowBounds;
      return a.Y===b.Y && a.X!==b.X && a.Width===b.Width && a.Height===b.Height;
    });
  });
}
// Launch Services can report the Data volume path for the same installed bundle.
function sameBundleFile(a,b){
  var ref=a.fileReferenceURL;
  return !ref.isNil() && ref.isEqual(b.fileReferenceURL);
}
function visibleSplitBoard(){
  var apps=$.NSRunningApplication.runningApplicationsWithBundleIdentifier("local.unixnu.SplitBoard");
  if(!Number(apps.count))return null;
  var rows=ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1,0)));
  for(var i=0;i<Number(apps.count);i++){
    var app=apps.objectAtIndex(i);
    if(sameBundleFile(app.bundleURL,$.NSURL.fileURLWithPath("/Applications/分体键盘.app")) &&
       hasBoardPanels(rows,Number(app.processIdentifier)))return app;
  }
  return null;
}
function toggleSplitBoard(){
  // The installed accessory app only supports reopen and quit, and rejects hide.
  var app=visibleSplitBoard();
  if(!app)return launchSplitBoard();
  if(!app.terminate)quickAlert("无法收起分体键盘","请点键盘上的「收起」。","好","取消");
  return true;
}
function openSplitBoard(){
  if(!wheelAllowed())return;
  hidePad();
  try{if(toggleSplitBoard())return;}catch(e){}
  if(quickAlert("无法打开分体键盘","请检查「应用程序」中的分体键盘。也可以临时使用胶囊内置键盘。","使用内置键盘","取消"))showKeyboard();
}
function showSystemKeyboard(){
  if(!wheelAllowed())return;
  hidePad();
  try{
    var path=ObjC.unwrap($.NSBundle.mainBundle.builtInPlugInsPath)+"/DBTouchPair.bundle";
    var bundle=$.NSBundle.bundleWithPath(path);
    if(bundle && bundle.load && $.NSClassFromString("TPSystemKeyboard").showKeyboard)return;
  }catch(e){}
  quickAlert("未能打开辅助功能键盘","请在系统设置 → 辅助功能 → 键盘中开启辅助功能键盘。");
}
function launchGlide(){
 hidePad();
 if(state.isVoiceActive)stopVoice();
 try{
   var path=glidePath();
   if(!path){quickAlert("未找到 Glide","请先将 Glide.app 安装到个人或系统的应用程序文件夹。");return;}
   var task=$.NSTask.alloc.init;
   task.setLaunchPath("/usr/bin/open");
   task.setArguments($(["-g",path]));
   task.launch;
   task.waitUntilExit;
   if(Number(task.terminationStatus)!==0)throw Error("open");
 }catch(e){quickAlert("未能打开 Glide","请检查应用程序文件夹中的 Glide 能否正常启动。");}
}
function padGeometry(p,side){
  var step=p.cell+2,d=p.badgeSize;
  pad.d=d;
  pad.step=step;
  pad.centers=[];
  if(state.padLayout==="fan"){
    var inner=[6,13,3,1,2,14];
    var outer=[0,7,11,4,5,12,10,9,8];
    var r1=Math.round(step*2.15),r2=r1+Math.round(step*1.12);
    var dir=side||-1;
    var raw={};
    function placeArc(items,radius){
      var n=items.length;
      var da=2*Math.asin(Math.min(0.92,(step*1.04)/(2*radius)));
      for(var k=0;k<n;k++){
        var ang=(k-(n-1)/2)*da;
        raw[items[k]]={x:dir*radius*Math.cos(ang),y:radius*Math.sin(ang)};
      }
    }
    placeArc(inner,r1);
    placeArc(outer,r2);
    var minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
    for(var id=0;id<15;id++){
      var pt=raw[id];
      if(pt.x<minX)minX=pt.x;
      if(pt.x>maxX)maxX=pt.x;
      if(pt.y<minY)minY=pt.y;
      if(pt.y>maxY)maxY=pt.y;
    }
    var margin=Math.ceil(d/2)+10;
    pad.w=Math.ceil(maxX-minX)+margin*2;
    pad.h=Math.ceil(maxY-minY)+margin*2;
    for(var j=0;j<15;j++){
      pad.centers[j]={x:raw[j].x-minX+margin,y:raw[j].y-minY+margin};
    }
    return;
  }
  // 4-column grid: rows ordered bottom (thumb-closest) to top, each row centered.
  var rows=[[6,13,9],[7,11,4,5],[12,10,14,8],[0,1,2,3]];
  var maxCols=4;
  pad.w=Math.max(p.width,maxCols*step+14);
  pad.h=rows.length*step+14;
  for(var r=0;r<rows.length;r++){
    var row=rows[r],n=row.length;
    var y=pad.h/2+(r-(rows.length-1)/2)*step;
    for(var c=0;c<n;c++){
      pad.centers[row[c]]={x:pad.w/2+(c-(n-1)/2)*step,y:y};
    }
  }
}
function glyph(parent,name,x,y,size,tint,desc){
  var image=makeSymbolImage(name,size,tint);
  var view=$.NSImageView.alloc.initWithFrame($.NSMakeRect(x-20,y-18,40,36));
  view.setImageScaling($.NSImageScaleNone);
  view.setImageAlignment($.NSImageAlignCenter);
  view.setImage(image);
  view.setAccessibilityLabel(desc);
  parent.addSubview(view);
  return view;
}
function moveStick(dx,dy){
  if(!pad.cap)return;
  var limit=pad.d*0.19,len=Math.sqrt(dx*dx+dy*dy);
  var scale=len?Math.min(0.6,limit/len):0;
  var c=pad.centers[6],r=pad.capSize/2;
  pad.cap.setFrameOrigin($.NSMakePoint(c.x-r+Math.round(dx*scale),c.y-r+Math.round(dy*scale)));
}
function showStick(pid,select){
  var same=pad.layout==="stick" && pad.window && pad.window.isVisible &&
    state.editPID===pid && !!pad.selectPID===select;
  hidePad();
  if(same || pid!==frontPID())return;
  if(!pad.window || pad.layout!=="stick" || pad.sizeKey!==state.sizeKey)buildPad(0,true);
  state.editPID=pid;
  setSelection(select);
  var f=state.panel.frame,v=state.panel.screen.visibleFrame;
  var x=f.origin.x+f.size.width-4-SIZE_PRESETS[state.sizeKey].cell/2-pad.w/2;
  var y=f.origin.y+f.size.height+8;
  if(y+pad.h+8>v.origin.y+v.size.height)y=f.origin.y-pad.h-8;
  var o=clampOriginToVisibleScreens(x,y,pad.w,pad.h);
  pad.window.setFrameOrigin($.NSMakePoint(o.x,o.y));
  pad.window.orderFrontRegardless;
  state.keysBox.setFillColor(color(.17,.38,.87,1));
}
function buildPad(side,solo){
  var p=SIZE_PRESETS[state.sizeKey],fan=solo || state.padLayout==="fan";
  pad.mouseIcon=null;
  if(solo){
    pad.d=p.badgeSize+20;
    pad.step=pad.w=pad.h=pad.d+4;
    pad.centers=[];
    pad.centers[6]={x:pad.w/2,y:pad.h/2};
  }else padGeometry(p,side);
  pad.sizeKey=state.sizeKey;
  pad.layout=solo?"stick":state.padLayout;
  pad.side=side||-1;
  pad.buttons=[];
  var frame=$.NSMakeRect(0,0,pad.w,pad.h);
  var win=$.DoubaoFloatingPanel.alloc.initWithContentRectStyleMaskBackingDefer(frame,128,$.NSBackingStoreBuffered,false);
  win.setFloatingPanel(true);win.setBecomesKeyOnlyIfNeeded(true);win.setHidesOnDeactivate(false);
  win.setOpaque(false);win.setBackgroundColor($.NSColor.clearColor);win.setHasShadow(!fan);
  win.setLevel($.NSStatusWindowLevel);win.setCollectionBehavior(1|16|256);
  var root=$.NSView.alloc.initWithFrame(frame);
  if(!fan){
    var shell=rectBox(root,frame,Math.round(p.height*0.38),color(0.085,0.10,0.145,0.96));
    shell.setBorderType($.NSLineBorder);
    shell.setBorderWidth(1);shell.setBorderColor(color(1,1,1,0.19));
  }
  var white=$.NSColor.whiteColor,d=pad.d;
  pad.centers.forEach(function(c,i){
    var bg=i===13?color(.035,.53,.43,1):i===6?color(0.16,0.40,0.96,1):(fan?color(0.085,0.10,0.145,0.94):color(1,1,1,0.115));
    var b=rectBox(root,$.NSMakeRect(c.x-d/2,c.y-d/2,d,d),d/2,bg);
    if(fan){b.setBorderType($.NSLineBorder);b.setBorderWidth(1);b.setBorderColor(color(1,1,1,0.22));}
    pad.buttons[i]={box:b,fill:bg};
    var size=p.iconSize-2;
    if(i===6){
      var off=Math.round(d*0.365);
      [["left",-off,0],["right",off,0],["up",0,off],["down",0,-off]].forEach(function(a){
        glyph(root,"chevron."+a[0],c.x+a[1],c.y+a[2],Math.round(d*0.15),color(1,1,1,0.88),"光标");
      });
      pad.capSize=Math.round(d*0.21)*2;
      var r=pad.capSize/2;
      pad.cap=rectBox(root,$.NSMakeRect(c.x-r,c.y-r,r*2,r*2),r,color(0.96,0.98,1,1));
      pad.cap.setAccessibilityLabel("拖动光标");
    }else if(i===13){
      pad.mouseIcon=glyph(root,"cursorarrow",c.x,c.y,p.iconSize,white,"打开触摸板");
    }else if(i===11){
      glyph(root,"shift",c.x,c.y,size,white,"切换摇杆选字");
    }else if(i===14){
      var spaceLabel=$.NSTextField.labelWithString("⌃␣");
      spaceLabel.setAlignment($.NSTextAlignmentCenter);
      spaceLabel.setFont($.NSFont.systemFontOfSizeWeight(Math.round(d*0.32),$.NSFontWeightSemibold));
      spaceLabel.setTextColor(color(0.45,0.85,1,1));
      var spH=Math.ceil(spaceLabel.intrinsicContentSize.height),spW=Math.ceil(spaceLabel.intrinsicContentSize.width);
      spaceLabel.setFrame($.NSMakeRect(c.x-spW/2,Math.round(c.y-spH/2),spW,spH));
      spaceLabel.setAccessibilityLabel("Control + 空格");root.addSubview(spaceLabel);
    }else if(i===8){

      var quitLabel=$.NSTextField.labelWithString("⌘Q");
      quitLabel.setAlignment($.NSTextAlignmentCenter);
      quitLabel.setFont($.NSFont.systemFontOfSizeWeight(Math.round(d*0.32),$.NSFontWeightSemibold));
      quitLabel.setTextColor(color(1,0.60,0.61,1));
      var textH=Math.ceil(quitLabel.intrinsicContentSize.height),textW=Math.ceil(quitLabel.intrinsicContentSize.width);
      quitLabel.setFrame($.NSMakeRect(c.x-textW/2,Math.round(c.y-textH/2),textW,textH));
      quitLabel.setAccessibilityLabel("退出当前应用 ⌘Q");root.addSubview(quitLabel);
    }else if(i===12){glyph(root,"keyboard",c.x,c.y,size,white,"显示或收起分体键盘");}else if(i===10){glyph(root,"camera",c.x,c.y,size,white,"截屏");}else if(i===9){
      glyph(root,"key",c.x,c.y,size-1,color(1,0.82,0.40,1),"填入密码");
    }else if(i===7){

      glyph(root,edits[10][3],c.x,c.y,size,white,"Tab");
    }else if(i===4||i===5){
      var half=Math.round(d*0.165);
      glyph(root,i===4?"shift":"control",c.x-half,c.y,Math.round(d*0.248),white,edits[i][0]);
      glyph(root,"return",c.x+half,c.y,Math.round(d*0.248),white,edits[i][0]);
    }else{
      glyph(root,edits[i][3],c.x,c.y,size,i===3?color(1,0.60,0.61,1):white,edits[i][0]);
    }
  });
  pad.view=$.DoubaoPadView.alloc.initWithFrame(frame);root.addSubview(pad.view);
  win.setContentView(root);pad.window=win;pad.root=root;
}
function setSelection(on){
  pad.selectPID=on?state.editPID:0;
  if(!pad.buttons[6])return;
  [6,11].forEach(function(i){
    var b=pad.buttons[i];
    if(!b)return;
    b.box.setFillColor(on?color(.49,.31,.94,1):b.fill);
  });
}
function repeatPadTimer(interval){
 var timer=$.NSTimer.timerWithTimeIntervalTargetSelectorUserInfoRepeats(
  interval,state.actionHandler,"onPadTick:",$(),true);
 $.NSRunLoop.mainRunLoop.addTimerForMode(timer,$.NSRunLoopCommonModes);
 return timer;
}
function startDelete(){
  pad.deleting=true;
  pad.deleteSent=false;
  pad.upCount=releaseCount();
  pad.deleteStart=padClock();
  pad.next=pad.deleteStart+380;
  pad.timer=repeatPadTimer(.03);
}
function tickDelete(){
  var now=padClock(),up=releaseCount();
  if(pad.choice!==3||!pad.window.isVisible||frontPID()!==state.editPID||
     (up!==null&&pad.upCount!==null&&up!==pad.upCount)){
    stopPad();return;
  }
  if(now<pad.next)return;
  // A lost release must not cause unbounded deletion. Never catch up missed ticks.
  if(!contactIsDown()||now-pad.deleteStart>=12000){
    if(pad.deleteSent)stopPad();
    else if(pad.timer){pad.timer.invalidate;pad.timer=null;}
    return;
  }
  pad.next=now+95;
  if(!pad.deleteSent)pad.buttons[3].box.setFillColor(color(.88,.23,.24,1));
  pad.deleteSent=true;
  fireEdit(3);
}
function stopPad(){
  if(pad.choice===13&&pointerPad.gesture){rememberPointer();pointerPad.gesture=null;pointerIcon(0,0);}
  pad.deleting=false;pad.deleteSent=false;

  pad.held=false; pad.direction=-1; pad.choice=-1;
  pad.next=0;pad.lastSent=-Infinity;pad.lastDrag=0;pad.origin=null;
  if(pad.timer){pad.timer.invalidate;pad.timer=null;}
  moveStick(0,0);
  pad.buttons.forEach(function(b){b.box.setFillColor(b.fill);});
  if(pad.selectPID)setSelection(pad.selectPID===state.editPID);
}
function hidePad(){closeBoard();closeTrack();clearPointer();closeTrend();clearFill();setSelection(false);

  stopPad();
  if(pad.window)pad.window.orderOut($());
  if(state.keysBox&&!state.isCapturing)state.keysBox.setFillColor(color(1,1,1,0.115));
}
function showShortcuts(){closeBoard();closeTrend();if(state.isCapturing)return;
  if(pad.window && pad.window.isVisible){hidePad();return;}
  var f=state.panel.frame, vf=state.panel.screen.visibleFrame;
  var side=(f.origin.x+f.size.width/2>=vf.origin.x+vf.size.width/2)?-1:1;
  if(!pad.window || pad.sizeKey!==state.sizeKey || pad.layout!==state.padLayout || (state.padLayout==="fan"&&pad.side!==side)){
    if(pad.window)pad.window.orderOut($());
    buildPad(side);
  }
  state.editPID=frontPID();
  var above=f.origin.y+f.size.height+7,below=f.origin.y-pad.h-7;
  var x,y;
  if(state.padLayout==="fan"){
    if(above+pad.h+8<=vf.origin.y+vf.size.height){
      x=side<0?(f.origin.x+f.size.width-pad.w):f.origin.x;y=above;
    }else if(below>=vf.origin.y+8){
      x=side<0?(f.origin.x+f.size.width-pad.w):f.origin.x;y=below;
    }else{
      x=side<0?(f.origin.x-pad.w-8):(f.origin.x+f.size.width+8);
      y=f.origin.y+(f.size.height-pad.h)/2;
    }
  }else{
    y=above+pad.h+8<=vf.origin.y+vf.size.height?above:below;
    x=f.origin.x+(f.size.width-pad.w)/2;
  }
  var o=clampOriginToVisibleScreens(x,y,pad.w,pad.h);
  pad.window.setFrameOrigin($.NSMakePoint(o.x,o.y));pad.window.orderFrontRegardless;
  state.keysBox.setFillColor(color(0.17,0.38,0.87,1));
}
function setPadLayout(mode){
  if(mode!=="grid"&&mode!=="fan")return;
  state.padLayout=mode;
  savePreferences();
  refreshMenuStates();
  var wasOpen=pad.layout!=="stick"&&pad.window&&pad.window.isVisible&&!pad.track&&!pad.list;
  if(wasOpen){hidePad();showShortcuts();}
}
function choiceAt(pt){
  if(pad.list)return pickerHit(pt);
  var radius=pad.step/2;
  for(var i=0;i<pad.centers.length;i++){
    if(!pad.centers[i])continue;
    var c=pad.centers[i],dx=pt.x-c.x,dy=pt.y-c.y;
    if(dx*dx+dy*dy<=radius*radius)return i;
  }
  return -1;
}
function direction(dx,dy){
  if(Math.max(Math.abs(dx),Math.abs(dy))<9)return -1;
  return Math.abs(dx)>=Math.abs(dy)?(dx<0?6:7):(dy<0?8:9);
}
// A delivered drag moves the stick directly. Only auto-repeat uses polling.
function padClock(){return Date.now();}
function releaseCount(){
  try { return Number($.CGEventSourceCounterForEventType(0,2)); }
  catch(e){return null;}
}
function pauseStick(){
  if(pad.timer){pad.timer.invalidate;pad.timer=null;}
  pad.direction=-1;
  pad.next=0;
  moveStick(0,0);
}
function startStick(pt){
  pad.origin={x:pt.x,y:pt.y};
  pad.held=true;
  pad.lastSent=-Infinity;
  pad.direction=-1;
  pad.buttons[6].box.setFillColor(pad.selectPID?color(.58,.42,1,1):color(0.22,0.49,1,1));
}
function dragStick(pt){
  if(!pad.held || !pad.origin)return;
  var dx=pt.x-pad.origin.x,dy=pt.y-pad.origin.y;
  var dir=direction(dx,dy);
  var now=padClock();
  if(dir<0){pauseStick();return;}
  moveStick(dx,dy);
  pad.lastDrag=now;
  pad.upCount=releaseCount();
  pad.interval=Math.max(110,220-2*Math.max(Math.abs(dx),Math.abs(dy)));
  if(dir!==pad.direction){
    pad.direction=dir;
    pad.next=now+350;
    if(now-pad.lastSent>=90){
      pad.lastSent=now;
      fireEdit(dir);
    } else pad.next=pad.lastSent+95;
  } else if(now>=pad.next){
    pad.next=now+pad.interval;
    pad.lastSent=now;
    fireEdit(dir);
  }
  if(!pad.timer){
    pad.timer=$.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(
      0.04,state.actionHandler,"onPadTick:",$(),true);
  }
}
function contactIsDown(){
  if(Number($.NSEvent.pressedMouseButtons)&1)return true;
  try {return !!$.CGEventSourceButtonState(0,0);} catch(e){return false;}
}
// The finger and the hardware pointer share one cursor. Keep the target separate
// until release so a drag cannot feed its own movement back into the pad.
var pointerPad={target:null,gesture:null,ring:null,pending:null,flash:null,flashTimer:null,lastClick:null};
function pointerBounds(){
 var screens=$.NSScreen.screens,frames=[];
 for(var i=0;i<Number(screens.count);i++)frames.push(screens.objectAtIndex(i).frame);
 return frames;
}
function nearestPoint(x,y,frames){
 var best=null,dist=Infinity;
 frames.forEach(function(f){
  var px=Math.max(f.origin.x,Math.min(x,f.origin.x+f.size.width-1));
  var py=Math.max(f.origin.y+1,Math.min(y,f.origin.y+f.size.height));
  var d=(x-px)*(x-px)+(y-py)*(y-py);
  if(d<dist){dist=d;best={x:px,y:py};}
 });
 return best;
}
function pointerOverPanel(p){
 return [pad.window,state.panel].some(function(win){
  if(!win||!win.isVisible)return false;
  var f=win.frame;
  return p.x>=f.origin.x-1&&p.x<=f.origin.x+f.size.width+1&&p.y>=f.origin.y-1&&p.y<=f.origin.y+f.size.height+1;
 });
}
function pointerIcon(dx,dy){
 if(!pad.mouseIcon)return;
 var c=pad.centers[13],k=Math.min(.48,pad.d*.17/Math.max(1,Math.sqrt(dx*dx+dy*dy)));
 pad.mouseIcon.setFrameOrigin($.NSMakePoint(c.x-20+Math.round(k*dx),c.y-18+Math.round(k*dy)));
}
function rememberPointer(){
 var m=pointerPad,p=m.target;
 if(!p||!isFinite(p.x)||!isFinite(p.y))return;
 m.saved={x:p.x,y:p.y};
 try{getDefaults().setObjectForKey($(JSON.stringify(m.saved)),DEFAULTS_PREFIX+"lastPointer");}catch(e){}
}
function lastPointer(f){
 var p=pointerPad.saved;
 if(!p)try{p=JSON.parse(ObjC.unwrap(getDefaults().stringForKey(DEFAULTS_PREFIX+"lastPointer")));}catch(e){}
 return p&&typeof p.x==="number"&&typeof p.y==="number"&&isFinite(p.x)&&isFinite(p.y)?
  {x:p.x,y:p.y}:{x:f.origin.x+f.size.width/2,y:f.origin.y+f.size.height/2};
}
function pointerFrameValue(el,key,type){
 var out=Ref();
 if(Number($.AXUIElementCopyAttributeValue(el,$(key),out))!==0)return null;
 var d=$.NSMutableData.dataWithLength(16);
 if(Number($.AXValueGetType(out[0]))!==type||!$.AXValueGetValue(out[0],type,d.mutableBytes))return null;
 // CGPoint and CGSize are both two native doubles.
 return $.NSValue.valueWithBytesObjCType(d.bytes,"{CGPoint=dd}").pointValue;
}
function controlAt(x,y,pid){
 var hit=Ref(),sys=$.AXUIElementCreateSystemWide();
 if(Number($.AXUIElementCopyElementAtPosition(sys,x,y,hit))!==0)return null;
 var el=hit[0];
 for(var i=0;el&&i<4;i++){
  var owner=Ref();
  if(Number($.AXUIElementGetPid(el,owner))!==0||Number(owner[0])!==pid)return null;
  var role=axText(el,"AXRole");
  if(["AXButton","AXCheckBox","AXRadioButton","AXPopUpButton","AXLink","AXTab","AXSwitch","AXMenuButton"].indexOf(role)>=0){
   var pos=pointerFrameValue(el,"AXPosition",1),size=pointerFrameValue(el,"AXSize",2);
   if(!pos||!size||size.x<4||size.y<4||size.x>200||size.y>70)return null;
   return {x:pos.x+size.x/2,y:pos.y+size.y/2};
  }
  if(["AXImage","AXStaticText","AXGroup"].indexOf(role)<0)return null;
  var parent=Ref();
  if(Number($.AXUIElementCopyAttributeValue(el,$("AXParent"),parent))!==0)return null;
  el=parent[0];
 }
 return null;
}
function pointerSnap(p,g,now){
 var h=g.frames[0].size.height;
 if(g.snap){
  if(Math.hypot(p.x-g.snap.x,p.y-g.snap.y)<=19)return g.snap;
  g.snap=null;g.nextScan=now+140;
 }
 if(Math.hypot(g.vx,g.vy)>145||now<g.nextScan||pointerOverPanel(p))return p;
 g.nextScan=now+115;
 try{
  var c=controlAt(p.x,h-p.y,g.pid);
  if(!c)return p;
  var center={x:c.x,y:h-c.y};
  if(Math.hypot(center.x-p.x,center.y-p.y)>15||pointerOverPanel(center))return p;
  var q=nearestPoint(center.x,center.y,g.frames);
  if(q.x!==center.x||q.y!==center.y)return p;
  g.snap=center;return center;
 }catch(e){return p;}
}

function clearPointerFlash(){
 var m=pointerPad;
 if(m.flashTimer){m.flashTimer.invalidate;m.flashTimer=null;}
 m.flash=null;
}
function pointerFlash(kind){
 var m=pointerPad;
 clearPointerFlash();
 if(!m.target||!pad.window.isVisible)return;
 m.flash=kind;
 showPointer();
 m.flashTimer=$.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(
  kind==="cancel"?.22:.18,state.actionHandler,"onPointerFlash:",$(),false);
}
function clearPointer(){
 var m=pointerPad;
 rememberPointer();cancelPointerClick(true);clearPointerFlash();m.target=null;m.gesture=null;m.snapped=false;m.lastClick=null;
 if(m.ring)m.ring.orderOut($());
}
function showPointer(){
 var m=pointerPad,p=m.target;
 if(!m.ring){
  var frame=$.NSMakeRect(0,0,30,30);
  var ring=$.DoubaoFloatingPanel.alloc.initWithContentRectStyleMaskBackingDefer(frame,128,$.NSBackingStoreBuffered,false);
  ring.setFloatingPanel(true);ring.setHidesOnDeactivate(false);
  ring.setOpaque(false);ring.setBackgroundColor($.NSColor.clearColor);ring.setHasShadow(false);
  ring.setIgnoresMouseEvents(true);ring.setLevel(Number($.NSStatusWindowLevel)+1);
  ring.setCollectionBehavior(1|16|256);
  var view=$.NSView.alloc.initWithFrame(frame);
  function circle(inset,width,tint){
   var r=15-inset,b=rectBox(view,$.NSMakeRect(inset,inset,2*r,2*r),r,$.NSColor.clearColor);
   b.setBorderType($.NSLineBorder);b.setBorderWidth(width);b.setBorderColor(tint);return b;
  }
  circle(1,4,color(.03,.09,.13,.78));m.edge=circle(2,2,color(.2,1,.78,1));
  rectBox(view,$.NSMakeRect(13,13,4,4),2,color(.12,.91,.7,1));
  ring.setContentView(view);m.ring=ring;
 }
 m.edge.setBorderColor(
  m.flash==="cancel"?color(1,.28,.22,1):
  m.flash==="ok"?color(.85,1,.96,1):
  pointerOverPanel(p)?color(1,.35,.25,1):
  m.snapped?color(1,.82,.20,1):color(.2,1,.78,1));
 m.ring.setFrameOrigin($.NSMakePoint(Math.round(p.x)-15,Math.round(p.y)-15));
 if(!m.ring.isVisible)m.ring.orderFrontRegardless;
}
function startPointer(pt){
 var m=pointerPad,now=padClock(),frames=pointerBounds(),f=state.panel.screen.frame;
 var ready=!!m.target;
 if(!ready)m.target=lastPointer(f);
 m.target=nearestPoint(m.target.x,m.target.y,frames);
 m.gesture={raw:m.target,nextScan:0,snap:null,x:pt.x,y:pt.y,frames:frames,start:now,time:now,ready:ready,drag:false,vx:0,vy:0,pid:state.editPID};
 pad.buttons[13].box.setFillColor(color(.05,.79,.57,1));
 showPointer();
}
function dragPointer(pt){
 var m=pointerPad,g=m.gesture;
 if(!g||g.cancel||g.right)return;
 var dx=pt.x-g.x,dy=pt.y-g.y,now=padClock();
 if(!g.drag&&Math.hypot(dx,dy)<(now-g.start<160?6:2))return;
 if(!pad.window.isVisible||g.pid!==frontPID()){g.cancel=true;return;}
 if(!g.drag){cancelPointerClick(false);m.lastClick=null;}
 g.drag=true;
 var dt=Math.max(1,now-g.time)/1000;
 g.time=now;g.vx=dx/dt;g.vy=dy/dt;
 g.x=pt.x;g.y=pt.y;
 var gain=pad.track?pad.track.gain||1:1;
 g.raw=nearestPoint(g.raw.x+dx*gain,g.raw.y+dy*gain,g.frames);
 m.target=pointerSnap(g.raw,g,now);m.snapped=!!g.snap;
 showPointer();
}
function closeTrack(){
 var t=pad.track;
 if(!t)return;
 stopPair(t);pad.track=null;clearPointer();stopPad();
 pad.window.setFrameDisplay(t.old,false);
 pad.window.setContentView(pad.root);
}
function trackGain(){
 try{
  var n=Number(getDefaults().doubleForKey(DEFAULTS_PREFIX+"trackGain"));
  if(n>=.5&&n<=3)return n;
 }catch(e){}
 return 1;
}
function paintGain(t){
 var x=t.left+(t.gain-.5)/2.5*(t.right-t.left);
 t.fill.setFrame($.NSMakeRect(t.left,t.h-28,Math.max(1,x-t.left),4));
 t.knob.setFrameOrigin($.NSMakePoint(x-9,t.h-35));
 t.value.setStringValue(t.gain.toFixed(1)+"×");
}
function slideGain(t,x,save){
 var u=Math.min(1,Math.max(0,(x-t.left)/(t.right-t.left)));
 t.gain=Math.round(5+25*u)/10;
 paintGain(t);
 if(save)try{getDefaults().setDoubleForKey(t.gain,DEFAULTS_PREFIX+"trackGain");}catch(e){}
}
function openTrack(){
 if(pad.track||pad.list)return;
 var old=pad.window.frame,f=state.panel.frame,vf=state.panel.screen.visibleFrame;
 var w=Math.round(f.size.width)+SIZE_PRESETS[state.sizeKey].cell,above=f.origin.y+f.size.height+7,below=f.origin.y-7;
 var up=vf.origin.y+vf.size.height-above-8,down=below-vf.origin.y-8;
 var h=Math.min(248,Math.floor(Math.max(up,down)));
 if(h<132)h=pad.h;
 var y=up>=h?above:below-h,o=clampOriginToVisibleScreens(f.origin.x,y,w,h);
 var frame=$.NSMakeRect(0,0,w,h),root=$.NSView.alloc.initWithFrame(frame);
 var white=$.NSColor.whiteColor,mint=color(.42,.96,.79,1);
 rectBox(root,frame,20,color(.075,.09,.135,.99));
 rectBox(root,$.NSMakeRect(10,10,w-20,h-60),15,color(.12,.19,.23,1));
 var t={old:old,h:h,w:w,root:root,ignoreUntil:0,gain:trackGain(),left:20,right:w-68};
 rectBox(root,$.NSMakeRect(t.left,h-28,t.right-t.left,4),2,color(1,1,1,.22));
 t.fill=rectBox(root,$.NSMakeRect(t.left,h-28,4,4),2,mint);
 t.knob=rectBox(root,$.NSMakeRect(0,h-35,18,18),9,white);
 t.knob.setAccessibilityLabel("鼠标灵敏度");
 t.value=trendLabel(root,"1.0×",w-34,h-26,48,13,mint,true);
 paintGain(t);
 var touch=$.DoubaoTrackView.alloc.initWithFrame(frame);
 touch.setAllowedTouchTypes(1);
 root.addSubview(touch);t.touch=touch;
 pad.track=t;
 pad.window.setFrameDisplay($.NSMakeRect(o.x,o.y,w,h),false);
 pad.window.setContentView(root);pad.window.orderFrontRegardless;
 var m=pointerPad,screen=state.panel.screen.frame,seed=m.target||lastPointer(screen);
 m.target=nearestPoint(seed.x,seed.y,pointerBounds());
 showPointer();startPair(t);
}
function stopPair(t){
 if(!t.pair)return;
 try{$.NSNotificationCenter.defaultCenter.removeObserverNameObject(state.actionHandler,$("DBPadPair114"),t.pair);}catch(ignore){}
 try{t.pair.stop;}catch(ignore){}
 t.pair=null;
}
function startPair(t){
 try{
  var path=ObjC.unwrap($.NSBundle.mainBundle.builtInPlugInsPath)+"/DBTouchPair.bundle";
  var bundle=$.NSBundle.bundleWithPath(path);
  if(!bundle||!bundle.load)throw Error("加载失败");
  t.pair=$.NSClassFromString("DBTouchPair").alloc.init;
  $.NSNotificationCenter.defaultCenter.addObserverSelectorNameObject(state.actionHandler,"onTrackPair:",$("DBPadPair114"),t.pair);
  var result=Number(t.pair.startForWindow(pad.window));
  if(result!==1)throw Error(String(result));
  pointerFeedback("双指识别已就绪");
 }catch(err){stopPair(t);pointerFeedback("触屏未接入 · "+String(err).slice(0,32));}
}
function pairBusy(t){
 var now=padClock();
 if(t.pairDown&&now-t.pairDown.time>850)t.pairDown=null;
 return !!t.pairDown||now<(t.blockUntil||0);
}
function trackPair(step,pid){
 var t=pad.track,m=pointerPad,now=padClock();
 if(!t||!pad.window.isVisible)return;
 if(step===1){
  if(t.sentRight&&now-t.sentRight<160)return;
  var p=t.zone==="surface"&&t.origin?t.origin:m.target;
  if(!p||t.zone==="gain")return;
  t.pairDown={time:now,pid:pid,x:p.x,y:p.y};
  m.lastClick=null;
  abortTrack();t.secondary=false;
  m.target={x:p.x,y:p.y};rememberPointer();showPointer();
  return;
 }
 var g=t.pairDown;
 if(!g)return;
 t.pairDown=null;t.blockUntil=now+100;
 if(step!==2||now-g.time>800||pid!==g.pid||pid!==frontPID()||!m.target||
   m.target.x!==g.x||m.target.y!==g.y){pointerFeedback("双指已取消");pointerFlash("cancel");return;}
 schedulePointerClick(g,1,1,pid,true);
 pointerFeedback("已识别双指");
}
function trackZone(pt){
 var t=pad.track;
 return pt.y>=t.h-48?"gain":"surface";
}
function beginTrack(pt,right){
 var t=pad.track;if(!t)return;
 stopPad();if(right)cancelPointerClick(true);
 t.zone=trackZone(pt);t.first={x:pt.x,y:pt.y};t.started=padClock();
 if(t.zone==="gain"){cancelPointerClick(false);slideGain(t,pt.x,false);return;}
 state.editPID=frontPID();pad.choice=13;
 startPointer(pt);t.origin={x:pointerPad.target.x,y:pointerPad.target.y};
 pointerPad.gesture.right=!!right;
}
function moveTrack(pt){
 var t=pad.track;if(!t||!t.zone)return;
 if(t.zone==="gain")slideGain(t,pt.x,false);
 else if(pointerPad.gesture&&!pointerPad.gesture.right)dragPointer(pt);
}
function endTrack(pt){
 var t=pad.track;if(!t||!t.zone)return;
 var zone=t.zone;t.zone=null;
 if(zone==="gain"){slideGain(t,pt.x,true);return;}
 var g=pointerPad.gesture;
 if(!g||g.cancel){stopPad();return;}
 if(!g.right)dragPointer(pt);
 finishPointer(pt);
}
function abortTrack(){
 if(pad.track){pad.track.zone=null;pad.track.group=null;}
 cancelPointerClick(true);stopPad();
}
function trackMouse(e,action,right){
 var t=pad.track;if(!t||pairBusy(t))return;
 try{
  var pt=e.locationInWindow,now=padClock();
  // Some drivers deliver a secondary mouse pair in addition to touch events.
  if(right&&action===0){
   if(now-(t.rightAt||-1000)<180)return;
   abortTrack();t.secondary=true;t.ignoreUntil=0;
  }
  if(t.group&&action===0&&now-t.group.last>750)abortTrack();
  if(t.group||now<t.ignoreUntil)return;
  if(action===0){
   t.secondary=right;
   var ctrl=false;
   try{ctrl=!!(Number(e.modifierFlags)&0x40000);}catch(ignore){}
   beginTrack(pt,right||ctrl);
  }else if(!!t.secondary===!!right){
   if(action===1)moveTrack(pt);
   else{t.secondary=false;endTrack(pt);}
  }
 }catch(err){t.secondary=false;abortTrack();pointerFeedback("触摸异常 · "+String(err).slice(0,35));}
}
function trackContacts(view,e,mask){
 var items=e.touchesMatchingPhaseInView(mask,view).allObjects,pts=[];
 for(var i=0;i<Number(items.count);i++){
  var p=items.objectAtIndex(i).locationInView(view);
  pts.push({x:Number(p.x),y:Number(p.y)});
 }
 return pts;
}
function trackTouch(view,e,phase){
 var t=pad.track;if(!t||t.secondary||pairBusy(t))return;
 try{
  if(phase===3){if(t.group)abortTrack();return;}
  var live=trackContacts(view,e,7),ended=trackContacts(view,e,8);
  var now=padClock(),all=live.concat(ended),group=t.group;
  if(phase===0&&group&&now-group.last>750){abortTrack();group=null;}
  // Some digitizers report only the changed contact on the second began.
  if(group&&phase===0&&live.length===1&&!group.two&&
     Math.hypot(group.first.x-live[0].x,group.first.y-live[0].y)>12){
   all=[group.first,live[0]];
  }
  if(!group){
   if(phase!==0||!live.length)return;
   if(t.zone)abortTrack();
   beginTrack(live[0],false);
   group=t.group={start:now,last:now,first:live[0],two:false,invalid:false};
  }
  group.last=now;
  if(all.length>2)group.invalid=true;
  if(!group.two&&all.length===2){
   group.two=true;group.points=all;
   var g=pointerPad.gesture;
   if(t.zone!=="surface"||!g||g.drag||now-group.start>320)group.invalid=true;
   else g.right=true;
  }
  if(group.two){
   // Finger ordering may swap between frames. Match the nearest start point.
   for(var i=0;i<all.length;i++){
    var p=all[i],a=group.points[0],b=group.points[1];
    if(trackZone(p)!=="surface"||Math.min(Math.hypot(p.x-a.x,p.y-a.y),Math.hypot(p.x-b.x,p.y-b.y))>18)group.invalid=true;
   }
   if(now-group.start>650)group.invalid=true;
  }
  if(phase===2&&!live.length){
   t.group=null;t.ignoreUntil=now+45;
   if(group.invalid){abortTrack();return;}
   endTrack(group.two?group.first:(ended[0]||group.first));
  }else if(!group.invalid&&!group.two&&phase===1&&live.length===1)moveTrack(live[0]);
 }catch(err){abortTrack();pointerFeedback("触点异常 · "+String(err).slice(0,35));}
}
function registerTrack(){
 ObjC.registerSubclass({name:"DoubaoTrackView",superclass:"NSView",methods:{
  "acceptsFirstMouse:":function(e){return true;},
  "mouseDown:":function(e){trackMouse(e,0,false);},
  "mouseDragged:":function(e){trackMouse(e,1,false);},
  "mouseUp:":function(e){trackMouse(e,2,false);},
  "rightMouseDown:":function(e){trackMouse(e,0,true);},
  "rightMouseDragged:":function(e){trackMouse(e,1,true);},
  "rightMouseUp:":function(e){trackMouse(e,2,true);},
  "touchesBeganWithEvent:":function(e){trackTouch(this,e,0);},
  "touchesMovedWithEvent:":function(e){trackTouch(this,e,1);},
  "touchesEndedWithEvent:":function(e){trackTouch(this,e,2);},
  "touchesCancelledWithEvent:":function(e){trackTouch(this,e,3);}
 }});
}

function pointerLocation(p){
 var frames=pointerBounds(),a=nearestPoint(p.x,p.y,frames);
 if(!a||a.x!==p.x||a.y!==p.y||pointerOverPanel(p))return null;
 return $.CGPointMake(Math.round(p.x),frames[0].size.height-Math.round(p.y));
}
function pointerEvent(type,loc,count){
 var e=$.CGEventCreateMouseEvent(null,type,loc,(type===3||type===4)?1:0);
 if(!e)throw Error("无法创建鼠标事件");
 $.CGEventSetFlags(e,0);
 if(type!==5)$.CGEventSetIntegerValueField(e,1,count);
 return e;
}
function moveToTarget(loc){
 // Posting a move can still position the pointer if warp is unavailable.
 try{$.CGWarpMouseCursorPosition(loc);}catch(e){}
 $.CGEventPost(0,pointerEvent(5,loc,0));
}
function finishMouseUp(job){
 if(!job||!job.downSent)return;
 job.downSent=false;
 try{
  var up=pointerEvent(job.right?4:2,job.loc,job.n);
  $.CGEventSetIntegerValueField(up,0,job.serial);
  $.CGEventPost(0,up);
 }catch(ignore){}
}
function cancelPointerClick(force){
 var job=pointerPad.pending;
 if(!job)return;
 if(!force&&job.phase!=="wait")return;
 pointerPad.pending=null;
 if(job.timer)job.timer.invalidate;
 finishMouseUp(job);
}
function schedulePointerClick(p,startCount,endCount,pid,right){
 cancelPointerClick(true);
 var job={x:p.x,y:p.y,n:startCount,end:endCount,right:!!right,pid:pid,time:padClock(),phase:"wait",loc:null,serial:0,downSent:false};
 if(right&&pad.track)pad.track.rightAt=job.time;
 pointerPad.pending=job;
 job.timer=$.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(
  right?.045:.035,state.actionHandler,"onPointerClick:",$(),false);
}
function pointerFeedback(text){
 pointerPad.feedback=text;

 try{if(state.menuItems.pointerStatus)state.menuItems.pointerStatus.setTitle("鼠标 · "+text);}catch(e){}
}
function failPointerClick(text){
 var m=pointerPad;
 if(m.target&&pad.window.isVisible)showPointer();
 pointerFeedback(text);
 pointerFlash("cancel");
}
function runPointerClick(){
 var m=pointerPad,job=m.pending;
 if(!job)return;
 m.pending=null;
 if(job.phase==="wait"){
  if(m.gesture||!m.target||m.target.x!==job.x||m.target.y!==job.y||!pad.window.isVisible||
     pad.list||temporaryPaste||state.isCapturing)
   return failPointerClick("已取消 · 操作已变化");
  if(job.pid!==frontPID())return failPointerClick("已取消 · 前台应用已切换");
  if(padClock()-job.time>900)return failPointerClick("已取消 · 等待超时");
  if(contactIsDown()){
   if(padClock()-job.time<350){
    m.pending=job;
    job.timer=$.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(
     .03,state.actionHandler,"onPointerClick:",$(),false);
    return;
   }
   return failPointerClick("已取消 · 仍检测到按压");
  }
  var loc=pointerLocation(job);
  if(!loc)return failPointerClick("已取消 · 落点被遮挡");
  if(!checkAccessibility(false)){failPointerClick("辅助功能未授权");checkAccessibility(true);openAccessibilitySettings();return;}
  job.loc=loc;
  if(m.ring)m.ring.orderOut($());
  moveToTarget(loc);
  job.phase="down";
  m.pending=job;
  job.timer=$.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(
   .025,state.actionHandler,"onPointerClick:",$(),false);
  return;
 }
 if(job.phase==="down"){
  if(job.pid!==frontPID()||contactIsDown()||!pad.window.isVisible)
   return failPointerClick(job.n===1?"已取消 · 窗口或触摸变化":"仅发送了前一次点击");
  job.serial=1+(Math.floor(padClock())%30000);
  var down=pointerEvent(job.right?3:1,job.loc,job.n);
  $.CGEventSetIntegerValueField(down,0,job.serial);
  $.CGEventPost(0,down);
  job.downSent=true;
  job.phase="up";
  m.pending=job;
  job.timer=$.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(
   .03,state.actionHandler,"onPointerClick:",$(),false);
  return;
 }
 if(job.phase==="up"){
  finishMouseUp(job);
  if(job.n<job.end){
   job.n++;
   job.phase="down";
   m.pending=job;
   job.timer=$.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(
    .045,state.actionHandler,"onPointerClick:",$(),false);
   return;
  }
  if(job.right&&pad.track)pad.track.sentRight=padClock();
  if(!job.right)m.lastClick={time:padClock(),x:job.x,y:job.y,pid:job.pid,count:job.end};
  else m.lastClick=null;
  pointerFeedback(job.right?"已发送右键":job.end===2?"已发送双击":job.end>=3?"已发送三击":"已发送左键");
  if(m.target&&pad.window.isVisible){showPointer();pointerFlash("ok");}
 }
}
function finishPointer(pt){
 var m=pointerPad,g=m.gesture,now=padClock();
 try{
  if(!g||g.cancel||!pad.window.isVisible||g.pid!==frontPID()||state.isCapturing||pad.list||temporaryPaste)return failPointerClick("已取消 · 操作已变化");
  if(g.drag){
   pointerFeedback("移动完成");
   dragPointer(pt);
   var loc=pointerLocation(m.target);
   if(loc)moveToTarget(loc);
   return;
  }
  var distance=Math.hypot(pt.x-g.x,pt.y-g.y);
  if(g.ready&&distance<(g.right?17:9)&&now-g.start<660&&!pointerOverPanel(m.target)){
   var startCount=1,endCount=1;
   if(!g.right){
    var p=m.pending,lc=m.lastClick;
    if(p&&!p.right&&p.phase==="wait"&&p.pid===g.pid&&Math.hypot(p.x-m.target.x,p.y-m.target.y)<8){
     startCount=p.n;endCount=Math.min(3,p.end+1);
    }else if(lc&&lc.pid===g.pid&&now-lc.time<420&&Math.hypot(lc.x-m.target.x,lc.y-m.target.y)<8){
     startCount=Math.min(3,lc.count+1);endCount=startCount;
    }
   }
   pointerFeedback("等待点击");
   schedulePointerClick(m.target,startCount,endCount,g.pid,!!g.right);
  }else{
   pointerFeedback(!g.ready?"已定位 · 再点一次才点击":pointerOverPanel(m.target)?"落点在悬浮窗上":"按住过久或手指移动");
   if(g.ready)pointerFlash("cancel");
  }
 }finally{stopPad();}
}

function padTick(){
 
  if(pad.deleting){try{tickDelete();}catch(e){stopPad();}return;}


  if(!pad.held||pad.direction<0)return;
  try {
    var now=padClock();
    var up=releaseCount();
    if(up!==null && pad.upCount!==null && up!==pad.upCount){pauseStick();return;}
    if(!pad.window.isVisible || frontPID()!==state.editPID){stopPad();return;}
    // A missing button flag must never discard a subsequent real drag.
    if(now-pad.lastDrag>=8000 || (now-pad.lastDrag>150 && !contactIsDown())){
      pauseStick();return;
    }
    if(now<pad.next)return;
    pad.next=now+pad.interval;
    pad.lastSent=now;
    fireEdit(pad.direction);
  }catch(e){pauseStick();}
}
function registerPad(){
 ObjC.registerSubclass({name:"DoubaoPadView",superclass:"NSView",methods:{
   "acceptsFirstMouse:":function(e){return true;},
   "mouseDown:":function(e){
     stopPad();
     state.editPID=frontPID();
     if(pad.selectPID&&pad.selectPID!==state.editPID)setSelection(false);

     var pt=this.convertPointFromView(e.locationInWindow,$());
     pad.choice=choiceAt(pt);
     if(pad.list){pad.list.start=pt.y;pad.list.base=pad.list.offset;return;}

     // Only the independent launcher works without TouchPill's own AX grant.
     if(pad.choice>=0 && pad.choice!==12 && !checkAccessibility(false)){
       pad.choice=-1;hidePad();checkAccessibility(true);openAccessibilitySettings();return;
     }
     if(pointerPad.target)clearPointer();
     if(pad.choice===3)startDelete();
     if(pad.choice===6){

       startStick(pt);
     } else if(pad.choice>=0&&pad.choice<pad.buttons.length)pad.buttons[pad.choice].box.setFillColor(color(0.23,0.46,1,1));
   },
   "scrollWheel:":function(e){
     if(pad.list){pad.choice=-1;scrollNames(pad.list.offset-Number(e.scrollingDeltaY)*(e.hasPreciseScrollingDeltas?1:18));}
   },
   "mouseDragged:":function(e){

     var pt=this.convertPointFromView(e.locationInWindow,$());
     if(pad.list){
       var delta=pt.y-pad.list.start;
       if(Math.abs(delta)>6||pad.choice<0){pad.choice=-1;scrollNames(pad.list.base+delta);}
       return;
     }
     if(pad.held){dragStick(pt);return;}

     if(pad.deleting&&pad.choice===3){
       var del=pad.centers[3];
       if(Math.hypot(pt.x-del.x,pt.y-del.y)<=pad.step*.56)return;
     }
     if(choiceAt(pt)!==pad.choice)stopPad();
   },
   "mouseUp:":function(e){
     if(pad.deleteSent || pad.held || pad.choice===6){stopPad();return;}
     var pt=this.convertPointFromView(e.locationInWindow,$()), choice=pad.choice;
     stopPad();
     if(choice<0 || choice===6 || choice!==choiceAt(pt) || frontPID()!==state.editPID)return;
     if(choice>=20){chooseEntry(choice);return;}
     if(choice===13){
       try{openTrack();}catch(err){closeTrack();quickAlert("无法打开触摸板",String(err));}
       return;
     }
     if(choice===12){openSplitBoard();return;}
     if(choice===10){triggerScreenshot();return;}
     if(choice===11){setSelection(!pad.selectPID);return;}

     if(choice===8){quitFront(state.editPID);return;}
     if(choice===9){fillOnce(state.editPID);return;}
     if(choice===14){fireEdit(12);return;}
     fireEdit(choice===7?10:choice);

   }
 }});
}

function startVoice() {
  hidePad();
  if (state.isVoiceActive) return;

  if (!checkAccessibility(false)) {
    checkAccessibility(true);
    openAccessibilitySettings();
    updateVisualState();
    return;
  }

  var keyCode = getEffectiveKeyCode();
  state.isVoiceActive = true;
  state.keyPostedDown = false;
  state.activeHeldKeyCode = keyCode;
  state.voiceStartTime = Date.now();
  state.pulseTick = 0;

  updateStatusBarIcon();
  updateVisualState();

  stopVoiceTimers();
  try {
    state.voicePID=frontPID();
    state.sourceTask=prepareDoubao();
    waitVoice();
  } catch(e) { voiceFailure(); return; }
  state.uiTimer = $.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(
    0.1,
    state.actionHandler,
    "onUITick:",
    $(),
    true
  );
}

function stopVoice() {
  if (!state.isVoiceActive) return;
  var heldCode = state.activeHeldKeyCode !== null ? state.activeHeldKeyCode : getEffectiveKeyCode();
  var shouldPostUp = state.keyPostedDown;
  if(state.sourceTask && state.sourceTask.isRunning)state.sourceTask.terminate;
  state.sourceTask=null;
  state.isVoiceActive = false;
  state.keyPostedDown = false;
  state.activeHeldKeyCode = null;
  stopVoiceTimers();
  if (shouldPostUp) {
    postShortcutKey(heldCode, false);
  }
  updateStatusBarIcon();
  updateVisualState();
}

function endCapture() {
  if (state.captureTimer) state.captureTimer.invalidate;
  if (state.shotDelayTimer) state.shotDelayTimer.invalidate;
  state.shotDelayTimer = null;
  state.captureTimer = null;
  state.captureTask = null;
  state.captureMode = null;
  state.toolbarSeen = false;
  state.isCapturing = false;
  updateVisualState();
}
function checkCapture() {
  if (!state.isCapturing || state.shotDelayTimer) return;
  try {
    if (state.captureTask) {
      // The command stays alive through interactive selection, including cancellation.
      if (!state.captureTask.isRunning) endCapture();
      return;
    }
    // The toolbar launcher hands off to Apple's separate screenshot UI.
    var apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier("com.apple.screencaptureui");
    if (Number(apps.count)>0) state.toolbarSeen = true;
    else if (state.toolbarSeen || Date.now()>=state.toolbarDeadline) endCapture();
  } catch (e) {
    endCapture();
  }
}
function beginCapture() {
  state.shotDelayTimer = null;
  if (!state.isCapturing) return;
  if (state.isVoiceActive || !launchScreenshot(state.captureMode)) {
    endCapture();
    return;
  }
  state.captureTimer = $.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(
    0.15,state.actionHandler,"onCaptureCheck:",$(),true);
  $.NSRunLoop.mainRunLoop.addTimerForMode(state.captureTimer,$.NSRunLoopCommonModes);
}
function triggerScreenshot() {
  if (state.isCapturing) return;
  hidePad();
  if (state.isVoiceActive) stopVoice();
  state.captureMode = state.shotPreset;
  state.isCapturing = true;
  updateVisualState();
  state.shotDelayTimer = $.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(
    0.18,state.actionHandler,"onFireScreenshot:",$(),false);
}

function applySizePreset(sizeKey) {
  hidePad();
  if (!SIZE_PRESETS[sizeKey]) return;
  state.sizeKey = sizeKey;
  savePreferences();

  if (state.panel) {
    var preset = SIZE_PRESETS[sizeKey];
    var oldFrame = state.panel.frame;
    var clamped = clampOriginToVisibleScreens(oldFrame.origin.x, oldFrame.origin.y, preset.width, preset.height);
    state.panel.setFrameDisplay($.NSMakeRect(clamped.x, clamped.y, preset.width, preset.height), true);
    layoutSubviews();
    saveWindowPosition();
  }
}

function setKeyPreset(presetKey) {
  if (!KEY_PRESETS[presetKey]) return;
  stopVoice();
  state.keyPreset = presetKey;
  if (presetKey === "auto") {
    detectDoubaoShortcutKeyCode();
  }
  savePreferences();
  updateVisualState();
}

function setShotPreset(presetKey) {
  if (!SCREENSHOT_PRESETS[presetKey]) return;
  state.shotPreset = presetKey;
  savePreferences();
  updateVisualState();
}

function resetWindowPosition() {
  hidePad();
  if (!state.panel) return;
  var preset = SIZE_PRESETS[state.sizeKey];
  var origin = getDefaultOrigin(preset.width, preset.height);
  state.panel.setFrameOrigin($.NSMakePoint(origin.x, origin.y));
  state.panel.orderFrontRegardless;
  saveWindowPosition();
}

function refreshMenuStates() {
  var trusted = checkAccessibility(false);
  var items = state.menuItems;

  if (items.axStatus) {
    items.axStatus.setTitle(trusted ? "权限状态：已授权 ✓" : "权限状态：未授权（请点击下方授权）");
  }
  if (items.toggleVisible && state.panel) {
    items.toggleVisible.setTitle(state.panel.isVisible ? "隐藏悬浮条" : "显示悬浮条");
  }

  // Screenshot modes
  if (items.shotAreaFile) items.shotAreaFile.setState(state.shotPreset === "area_file" ? $.NSControlStateValueOn : $.NSControlStateValueOff);
  if (items.shotAreaClip) items.shotAreaClip.setState(state.shotPreset === "area_clip" ? $.NSControlStateValueOn : $.NSControlStateValueOff);
  if (items.shotToolbar)  items.shotToolbar.setState(state.shotPreset === "toolbar" ? $.NSControlStateValueOn : $.NSControlStateValueOff);
  if (items.shotFullFile) items.shotFullFile.setState(state.shotPreset === "full_file" ? $.NSControlStateValueOn : $.NSControlStateValueOff);

  // Voice shortcut keys
  var detectedLabel = CODE_TO_SHORT_LABEL[detectDoubaoShortcutKeyCode()] || ("Key " + state.detectedKeyCode);
  if (items.keyAuto) {
    items.keyAuto.setTitle("  自动跟随豆包设置（当前：" + detectedLabel + "）");
    items.keyAuto.setState(state.keyPreset === "auto" ? $.NSControlStateValueOn : $.NSControlStateValueOff);
  }
  if (items.keyLeftOpt)  items.keyLeftOpt.setState(state.keyPreset === "left_option" ? $.NSControlStateValueOn : $.NSControlStateValueOff);
  if (items.keyRightOpt) items.keyRightOpt.setState(state.keyPreset === "right_option" ? $.NSControlStateValueOn : $.NSControlStateValueOff);
  if (items.keyRightCmd) items.keyRightCmd.setState(state.keyPreset === "right_cmd" ? $.NSControlStateValueOn : $.NSControlStateValueOff);
  if (items.keyLeftCmd)  items.keyLeftCmd.setState(state.keyPreset === "left_cmd" ? $.NSControlStateValueOn : $.NSControlStateValueOff);
  if (items.keyFn)       items.keyFn.setState(state.keyPreset === "fn_key" ? $.NSControlStateValueOn : $.NSControlStateValueOff);

  // Sizes
  if (items.sizeSmall)  items.sizeSmall.setState(state.sizeKey === "small" ? $.NSControlStateValueOn : $.NSControlStateValueOff);
  if (items.sizeMedium) items.sizeMedium.setState(state.sizeKey === "medium" ? $.NSControlStateValueOn : $.NSControlStateValueOff);
  if (items.sizeLarge)  items.sizeLarge.setState(state.sizeKey === "large" ? $.NSControlStateValueOn : $.NSControlStateValueOff);

  // Pad layout
  if(items.fade)items.fade.setState(fade.enabled?1:0);
  if(items.split)items.split.setState(board.split?1:0);
  if(items.keyboard)items.keyboard.setTitle(board.visible?"收起内置键盘":"打开内置键盘");
  if (items.layoutGrid) items.layoutGrid.setState(state.padLayout === "grid" ? $.NSControlStateValueOn : $.NSControlStateValueOff);
  if (items.layoutFan)  items.layoutFan.setState(state.padLayout === "fan" ? $.NSControlStateValueOn : $.NSControlStateValueOff);

  // Launch at login
  if (items.launchAtLogin) {
    var loginStatus = getLoginItemStatus();
    if (loginStatus === 1) {
      items.launchAtLogin.setTitle("开机自启");
      items.launchAtLogin.setState($.NSControlStateValueOn);
    } else if (loginStatus === 2) {
      items.launchAtLogin.setTitle("开机自启（需在系统设置中允许…）");
      items.launchAtLogin.setState($.NSControlStateValueMixed);
    } else {
      items.launchAtLogin.setTitle("开机自启");
      items.launchAtLogin.setState($.NSControlStateValueOff);
    }
  }
}

function registerClasses() {
  registerBoard();
  registerPad();
  registerTrack();
  registerTrend();
  ObjC.registerSubclass({
    name: "DoubaoFloatingPanel",
    superclass: "NSPanel",
    methods: {
      "canBecomeKeyWindow": function() { return false; },
      "canBecomeMainWindow": function() { return false; }
    }
  });

  ObjC.registerSubclass({
    name: "DoubaoActionHandler",
    superclass: "NSObject",
    protocols: ["NSMenuDelegate"],
    methods: {
      "configureFill:": {types:["void",["id"]],implementation:function(sender){configureFill();}},
      "restorePaste:": {types:["void",["id"]],implementation:function(timer){finishPaste();}},
      "expireFill:": {types:["void",["id"]],implementation:function(timer){clearFill();}},
      "onTrackPair:": {types:["void",["id"]],implementation:function(note){
        try{
         var u=note.userInfo;
         trackPair(Number(u.objectForKey($("step")).intValue),Number(u.objectForKey($("owner")).intValue));
        }catch(e){pointerFeedback("双指异常 · "+String(e).slice(0,32));}
      }},
      "onPointerClick:": {types:["void",["id"]],implementation:function(timer){
        try{runPointerClick();}catch(e){clearPointer();quickAlert("未能点击鼠标",String(e));}
      }},
      "onPointerFlash:": {types:["void",["id"]],implementation:function(timer){
        clearPointerFlash();
        if(pointerPad.target&&pad.window.isVisible)showPointer();
      }},
      "onBoardDelete:": {types:["void",["id"]],implementation:function(timer){
        try{tickBoardDelete(timer);}catch(e){timer.invalidate;endBoardPress();boardPaint();}
      }},
      "onWheelDelete:": {types:["void",["id"]],implementation:function(timer){
        try{tickWheelDelete(timer);}catch(e){timer.invalidate;if(wheel.gesture)cancelWheelGesture(wheel.gesture);}
      }},
      "onPadTick:": {types:["void",["id"]],implementation:function(timer){padTick();}},
      "onFireShortcutDown:": {
        types: ["void", ["id"]],
        implementation: function(timer) {
          state.keyPressTimer = null;
          if (!state.isVoiceActive || state.activeHeldKeyCode === null) return;
          if (frontPID()!==state.voicePID){stopVoice();return;}
          if (state.sourceTask.isRunning) {
            if (Date.now()-state.voiceStartTime>4000){voiceFailure();return;}
            waitVoice();return;
          }
          if (state.sourceTask.terminationStatus!==0){voiceFailure();return;}
          state.sourceTask=null;
          state.keyPostedDown = postShortcutKey(state.activeHeldKeyCode, true);
          if (!state.keyPostedDown) stopVoice();
        }
      },
      "onUITick:": {
        types: ["void", ["id"]],
        implementation: function(timer) {
          if (!state.isVoiceActive) {
            stopVoiceTimers();
            return;
          }
          var elapsedSec = (Date.now() - state.voiceStartTime) / 1000.0;
          if (elapsedSec >= 120.0) {
            stopVoice();
            return;
          }
          state.pulseTick = (state.pulseTick + 1) % 24;
          updateVisualState();
        }
      },
      "onFireScreenshot:": {
        types: ["void", ["id"]],
        implementation: function(timer) { beginCapture(); }
      },
      "onCaptureCheck:": {
        types: ["void", ["id"]],
        implementation: function(timer) { checkCapture(); }
      },
      "onAXPoll:": {
        types: ["void", ["id"]],
        implementation: function(timer) {
          if(pad.list&&!sameApp(pad.list))clearFill();
          if(pad.selectPID&&frontPID()!==pad.selectPID)setSelection(false);
          if (state.panel){
            refreshMeters();idleTick();
            if(board.visible && JSON.stringify(currentBoardGeometry())!==board.signature)layoutBoard();
          }
          var prev = state.axTrusted;
          var now = checkAccessibility(false);
          if (prev !== now) {
            updateVisualState();
          }
        }
      },
      "menuWillOpen:": function(menu) {
        refreshMenuStates();
      },
      "releaseStuckKeys:": {
        types: ["void", ["id"]],
        implementation: function(sender) {
          stopVoice();
          if (!checkAccessibility(false)) {
            checkAccessibility(true);
            openAccessibilitySettings();
            return;
          }
          // Clear only the modifiers used by the old screenshot commands.
          var flags = 0;
          var keys = [56, 55, 59];
          for (var i = 0; i < keys.length; i++) {
            var ev = $.CGEventCreateKeyboardEvent(null, keys[i], false);
            if (ev) {
              $.CGEventSetFlags(ev, flags);
              $.CGEventPost($.kCGHIDEventTap, ev);
            }
          }
        }
      },
      "togglePanelVisible:": {

        types: ["void", ["id"]],
        implementation: function(sender) {
          if (!state.panel) return;
          if (state.panel.isVisible) {
            stopVoice();
            hidePad();
            state.panel.orderOut($());
          } else {
            state.panel.orderFrontRegardless;
          }
        }
      },
      "triggerShotFromMenu:": {
        types: ["void", ["id"]],
        implementation: function(sender) { triggerScreenshot(); }
      },
      "setShotAreaFile:": {
        types: ["void", ["id"]],
        implementation: function(sender) { setShotPreset("area_file"); }
      },
      "setShotAreaClip:": {
        types: ["void", ["id"]],
        implementation: function(sender) { setShotPreset("area_clip"); }
      },
      "setShotToolbar:": {
        types: ["void", ["id"]],
        implementation: function(sender) { setShotPreset("toolbar"); }
      },
      "setShotFullFile:": {
        types: ["void", ["id"]],
        implementation: function(sender) { setShotPreset("full_file"); }
      },
      "setSizeSmall:": {
        types: ["void", ["id"]],
        implementation: function(sender) { applySizePreset("small"); }
      },
      "setSizeMedium:": {
        types: ["void", ["id"]],
        implementation: function(sender) { applySizePreset("medium"); }
      },
      "setSizeLarge:": {
        types: ["void", ["id"]],
        implementation: function(sender) { applySizePreset("large"); }
      },
      "bindWheel:": {types:["void",["id"]],implementation:function(sender){
        var t=Number(sender.tag),i=Math.floor(t/100),cmd=t%100;
        if(t===-1){if(quickAlert("恢复默认轮盘？","将替换全部 24 个位置。","恢复","取消"))bindSlot(-1);return;}
        if(cmd===90)chooseKey(i);else if(cmd===91)chooseApp(i);else bindSlot(i,cmd);
      }},
      "toggleFade:": {types:["void",["id"]],implementation:function(sender){
        fade.enabled=!fade.enabled;getDefaults().setBoolForKey(!fade.enabled,DEFAULTS_PREFIX+"noFade");
        wakePill();refreshMenuStates();
      }},
      "toggleSplit:": {types:["void",["id"]],implementation:function(sender){
        board.split=!board.split;getDefaults().setBoolForKey(!board.split,DEFAULTS_PREFIX+"joined");
        if(board.visible)layoutBoard();refreshMenuStates();
      }},
      "openSplitBoard:": {types:["void",["id"]],implementation:function(sender){openSplitBoard();}},
      "toggleKeyboard:": {types:["void",["id"]],implementation:function(sender){showKeyboard();}},
      "openGlide:": {types:["void",["id"]],implementation:function(sender){launchGlide();}},
      "setLayoutGrid:": {
        types: ["void", ["id"]],
        implementation: function(sender) { setPadLayout("grid"); }
      },
      "setLayoutFan:": {
        types: ["void", ["id"]],
        implementation: function(sender) { setPadLayout("fan"); }
      },
      "setKeyAuto:": {
        types: ["void", ["id"]],
        implementation: function(sender) { setKeyPreset("auto"); }
      },
      "setKeyLeftOpt:": {
        types: ["void", ["id"]],
        implementation: function(sender) { setKeyPreset("left_option"); }
      },
      "setKeyRightOpt:": {
        types: ["void", ["id"]],
        implementation: function(sender) { setKeyPreset("right_option"); }
      },
      "setKeyRightCmd:": {
        types: ["void", ["id"]],
        implementation: function(sender) { setKeyPreset("right_cmd"); }
      },
      "setKeyLeftCmd:": {
        types: ["void", ["id"]],
        implementation: function(sender) { setKeyPreset("left_cmd"); }
      },
      "setKeyFn:": {
        types: ["void", ["id"]],
        implementation: function(sender) { setKeyPreset("fn_key"); }
      },
      "resetPosition:": {
        types: ["void", ["id"]],
        implementation: function(sender) { resetWindowPosition(); }
      },
      "toggleLaunchAtLogin:": {
        types: ["void", ["id"]],
        implementation: function(sender) { toggleLaunchAtLogin(); }
      },
      "openAXSettings:": {
        types: ["void", ["id"]],
        implementation: function(sender) {
          checkAccessibility(true);
          openAccessibilitySettings();
        }
      },
      "quitApp:": {
        types: ["void", ["id"]],
        implementation: function(sender) {
          stopVoice();
          finishPaste();saveTrend();$.NSApplication.sharedApplication.terminate($());
        }
      }
    }
  });

  // One overlay handles taps and drags across the whole capsule.
  ObjC.registerSubclass({
    name: "DoubaoTouchOverlayView",
    superclass: "NSView",
    methods: {
      "acceptsFirstMouse:": function(event) { return true; },
      "menuForEvent:": function(event) { return $(); },
      "mouseDown:": function(event) {
        var loc = this.convertPointFromView(event.locationInWindow, $());
        wakePill();
        state.tapTarget = zone(loc.x,SIZE_PRESETS[state.sizeKey],loc.y);
        closeWheel();
        state.dragStartMouse = $.NSEvent.mouseLocation;
        if(state.tapTarget==="keys" && wheelAllowed()){
          wheel.gesture={x:state.dragStartMouse.x,y:state.dragStartMouse.y,
            time:Number(event.timestamp)*1000,pid:frontPID(),mode:"pending",index:-1};
        }
        state.dragStartOrigin = state.panel.frame.origin;
        state.isDragging = false;
      },
      "mouseDragged:": function(event) {
        if (state.dragStartMouse) updateGesture($.NSEvent.mouseLocation,Number(event.timestamp)*1000);
      },
      "mouseUp:": function(event) {
        if (!state.dragStartMouse) return;
        updateGesture($.NSEvent.mouseLocation,Number(event.timestamp)*1000);
        var g=wheel.gesture;
        closeWheel();
        var moved = state.isDragging, target = state.tapTarget;
        state.dragStartMouse = state.dragStartOrigin = state.tapTarget = null;
        state.isDragging = false;
        if (moved) { saveWindowPosition(); return; }
        if(g && g.mode!=="pending"){commitWheel(g);return;}
        var loc = this.convertPointFromView(event.locationInWindow, $());
        var p = SIZE_PRESETS[state.sizeKey];
        if (loc.x < 0 || loc.y < 0 || loc.x >= p.width || loc.y >= p.height || zone(loc.x,p,loc.y) !== target) return;
        if (target === "stats") {toggleTrend();return;}
        if (target === "keys") {
          if(pad.window && pad.window.isVisible)hidePad();
        } else if (state.isVoiceActive) {
          stopVoice();
        } else {
          startVoice();
        }
      },
      "rightMouseDown:": function(event) { return; },
      "rightMouseUp:": function(event) { return; }
    }
  });
}

function buildMenu() {
  var menu = $.NSMenu.alloc.initWithTitle("TouchPill");
  menu.setDelegate(state.actionHandler);

  function addItem(title, selector, enabled) {
    var item = $.NSMenuItem.alloc.initWithTitleActionKeyEquivalent(title, selector || "", "");
    if (selector) {
      item.setTarget(state.actionHandler);
    }
    if (enabled === false) {
      item.setEnabled(false);
    }
    menu.addItem(item);
    return item;
  }

  state.menuItems.axStatus = addItem("权限检查中…", "", false);
  state.menuItems.pointerStatus = addItem("鼠标 · 尚未点击", "", false);
  menu.addItem($.NSMenuItem.separatorItem);

  addItem("管理密码…", "configureFill:", true);
  menu.addItem($.NSMenuItem.separatorItem);
  addItem("解除卡键（⌘ ⇧ ⌃）", "releaseStuckKeys:", true);
  addItem("立刻截屏", "triggerShotFromMenu:", true);
  state.menuItems.toggleVisible = addItem("隐藏悬浮条", "togglePanelVisible:", true);
  state.menuItems.resetPos = addItem("重置悬浮条位置", "resetPosition:", true);
  menu.addItem($.NSMenuItem.separatorItem);

  addItem("截屏方式", "", false);
  state.menuItems.shotAreaFile = addItem(SCREENSHOT_PRESETS.area_file.menuTitle, "setShotAreaFile:", true);
  state.menuItems.shotAreaClip = addItem(SCREENSHOT_PRESETS.area_clip.menuTitle, "setShotAreaClip:", true);
  state.menuItems.shotToolbar  = addItem(SCREENSHOT_PRESETS.toolbar.menuTitle,   "setShotToolbar:", true);
  state.menuItems.shotFullFile = addItem(SCREENSHOT_PRESETS.full_file.menuTitle, "setShotFullFile:", true);
  menu.addItem($.NSMenuItem.separatorItem);

  addItem("语音快捷键", "", false);
  state.menuItems.keyAuto     = addItem("  自动跟随豆包设置", "setKeyAuto:", true);
  state.menuItems.keyLeftOpt  = addItem("  左 Option (⌥)", "setKeyLeftOpt:", true);
  state.menuItems.keyRightOpt = addItem("  右 Option (右⌥)", "setKeyRightOpt:", true);
  state.menuItems.keyRightCmd = addItem("  右 Command (右⌘)", "setKeyRightCmd:", true);
  state.menuItems.keyLeftCmd  = addItem("  左 Command (左⌘)", "setKeyLeftCmd:", true);
  state.menuItems.keyFn       = addItem("  Fn / 地球键", "setKeyFn:", true);
  menu.addItem($.NSMenuItem.separatorItem);

  addItem("悬浮条大小", "", false);
  state.menuItems.sizeSmall  = addItem("  小", "setSizeSmall:", true);
  state.menuItems.sizeMedium = addItem("  中", "setSizeMedium:", true);
  state.menuItems.sizeLarge  = addItem("  大（适合触屏）", "setSizeLarge:", true);
  menu.addItem($.NSMenuItem.separatorItem);

  buildBindings(addItem("自定义双层轮盘","",true));
  state.menuItems.fade=addItem("闲置 10 秒后淡化","toggleFade:",true);
  addItem("显示或收起分体键盘","openSplitBoard:",true);
  state.menuItems.keyboard=addItem("打开内置键盘","toggleKeyboard:",true);
  state.menuItems.split=addItem("内置键盘左右分体","toggleSplit:",true);
  if(glidePath())addItem("打开 Glide 键盘","openGlide:",true);
  menu.addItem($.NSMenuItem.separatorItem);
  addItem("快捷面板样式", "", false);
  state.menuItems.layoutGrid = addItem("  四列网格（默认）", "setLayoutGrid:", true);
  state.menuItems.layoutFan  = addItem("  双层扇形", "setLayoutFan:", true);
  menu.addItem($.NSMenuItem.separatorItem);

  state.menuItems.launchAtLogin = addItem("开机自启", "toggleLaunchAtLogin:", true);
  state.menuItems.openAX = addItem("打开权限设置…", "openAXSettings:", true);
  menu.addItem($.NSMenuItem.separatorItem);

  state.menuItems.quit = addItem("退出触摸胶囊", "quitApp:", true);

  state.menu = menu;
}

function setupStatusItem() {
  var statusBar = $.NSStatusBar.systemStatusBar;
  var item = statusBar.statusItemWithLength($.NSVariableStatusItemLength);
  item.setMenu(state.menu);
  state.statusItem = item;
  updateStatusBarIcon();
}

function setupFloatingPanel() {
  var preset = SIZE_PRESETS[state.sizeKey];
  var d = getDefaults();
  var origin;
  if (d.boolForKey(DEFAULTS_PREFIX + "hasPos")) {
    origin = clampOriginToVisibleScreens(
      d.doubleForKey(DEFAULTS_PREFIX + "posX"),
      d.doubleForKey(DEFAULTS_PREFIX + "posY"),
      preset.width,
      preset.height
    );
  } else {
    origin = getDefaultOrigin(preset.width, preset.height);
  }

  var frame = $.NSMakeRect(origin.x, origin.y, preset.width, preset.height);
  var panel = $.DoubaoFloatingPanel.alloc.initWithContentRectStyleMaskBackingDefer(
    frame,
    128,
    $.NSBackingStoreBuffered,
    false
  );

  panel.setFloatingPanel(true);
  panel.setBecomesKeyOnlyIfNeeded(true);
  panel.setHidesOnDeactivate(false);
  panel.setOpaque(false);
  // Non-zero invisible alpha prevents macOS 27 WindowServer click-through
  panel.setBackgroundColor($.NSColor.colorWithSRGBRedGreenBlueAlpha(0, 0, 0, 0.005));
  panel.setHasShadow(true);
  panel.setMovableByWindowBackground(false);
  panel.setLevel($.NSStatusWindowLevel);
  panel.setCollectionBehavior(1 | 16 | 256);

  var rootView = $.NSView.alloc.initWithFrame($.NSMakeRect(0, 0, preset.width, preset.height));

  var bgBox = $.NSBox.alloc.initWithFrame($.NSMakeRect(0, 0, preset.width, preset.height));
  bgBox.setBoxType($.NSBoxCustom);
  bgBox.setBorderType($.NSLineBorder);
  bgBox.setTitlePosition($.NSNoTitle);
  bgBox.setContentViewMargins($.NSMakeSize(0, 0));
  rootView.addSubview(bgBox);

  var badgeBox = $.NSBox.alloc.initWithFrame($.NSMakeRect(0, 0, preset.badgeSize, preset.badgeSize));
  badgeBox.setBoxType($.NSBoxCustom);
  badgeBox.setBorderType($.NSNoBorder);
  badgeBox.setTitlePosition($.NSNoTitle);
  badgeBox.setContentViewMargins($.NSMakeSize(0, 0));
  rootView.addSubview(badgeBox);

  var micImgView = $.NSImageView.alloc.initWithFrame($.NSMakeRect(0, 0, preset.badgeSize, preset.badgeSize));
  micImgView.setImageScaling($.NSImageScaleNone);
  rootView.addSubview(micImgView);

  state.keysBox=rectBox(rootView,$.NSMakeRect(0,0,40,40),20,color(1,1,1,0.115));
  var keysImgView=$.NSImageView.alloc.initWithFrame($.NSMakeRect(0,0,40,40));
  keysImgView.setImageScaling($.NSImageScaleNone);
  keysImgView.setAccessibilityLabel("滑动打开双层轮盘");
  rootView.addSubview(keysImgView);
  state.labels=meters.map(function(name,i){
    var label=$.NSTextField.labelWithString(name+" —");
    label.setAlignment($.NSTextAlignmentLeft);
    label.setTextColor([color(0.62,0.80,1,1),color(0.52,0.91,0.82,1),color(0.83,0.76,1,1),$.NSColor.lightGrayColor][i]);
    label.setDrawsBackground(false);
    label.setBordered(false);
    label.setEditable(false);
    label.setSelectable(false);
    rootView.addSubview(label);
    return label;
  });
  var touchView =
 $.DoubaoTouchOverlayView.alloc.initWithFrame($.NSMakeRect(0, 0, preset.width, preset.height));
  rootView.addSubview(touchView);

  panel.setContentView(rootView);

  state.panel = panel;
  state.rootView = rootView;
  state.bgBox = bgBox;
  state.touchView = touchView;
  state.badgeBox = badgeBox;
  state.micImageView = micImgView;
  state.keysImageView = keysImgView;

  layoutSubviews();
  refreshMeters();
  panel.orderFrontRegardless;
}

function initApp() {
  if (state.initialized) {
    if (state.panel) state.panel.orderFrontRegardless;
    return;
  }
  state.initialized = true;

  var app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);

  loadPreferences();
  detectDoubaoShortcutKeyCode();
  registerClasses();

  state.actionHandler = $.DoubaoActionHandler.alloc.init;
  checkAccessibility(false);
  checkLaunchPermissions();

  buildMenu();
  setupStatusItem();
  setupFloatingPanel();
  try { state.startupInputTask=prepareDoubao(true); } catch(e) {}
  try{initializeCollection();}catch(e){keychainProblem(-26275);}
  refreshMenuStates();

  state.axPollTimer = $.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(
    2.0,
    state.actionHandler,
    "onAXPoll:",
    $(),
    true
  );

  if (!state.axTrusted) {
    checkAccessibility(true);
  }
}

function run() {
  initApp();
}

function reopen() {
  if (state.panel) {
    state.panel.orderFrontRegardless;
  }
}

function quit() {
  stopVoice();
  finishPaste();saveTrend();$.NSApplication.sharedApplication.terminate($());
}














