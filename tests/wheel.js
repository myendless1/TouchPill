// cat src/main.js tests/wheel.js | osascript -l JavaScript
// Real AppKit windows, simulated events. No key is sent to another application.
function run(){
  function expect(ok,msg){if(!ok)throw Error(msg);}
  Object.keys(SIZE_PRESETS).forEach(function(k){
    var p=SIZE_PRESETS[k],x=buttonStart(p);
    expect(zone(x-1,p)==="stats" && zone(x,p)==="voice" && zone(x+p.cell-1,p)==="voice" &&
      zone(x+p.cell,p)==="keys" && zone(p.width-1,p)==="keys","compact pill "+k);
  });
  expect(wheelDefaults[10][1]===36 && wheelDefaults[10][2]===0,"plain return on wheel");
  expect(wheelMode(7,800)==="pending","tap");
  expect(wheelMode(8,499)==="wheel","slide");
  expect(wheelMode(8,500)==="move","hold to move");
  expect(wheelChoice(0,23,0)===-1,"center");
  expect(wheelChoice(0,213,0)===-1,"overshoot");
  expect(wheelChoice(43,100,0)===0,"boundary jitter");
  expect(wheelChoice(55,100,0)===1,"sector change");
  expect(wheelChoice(0,120,0)===0 && wheelChoice(0,124,0)===8 &&
         wheelChoice(0,109,8)===8 && wheelChoice(0,104,8)===0,"ring hysteresis");
  var applications=$.NSURL.fileURLWithPath("/Applications");
  expect(sameBundleFile(applications,$.NSURL.fileURLWithPath("/System/Volumes/Data/Applications")),"Data volume alias");
  expect(!sameBundleFile(applications,$.NSURL.fileURLWithPath("/System")),"different file");
  var app=$.NSApplication.sharedApplication;
  registerClasses();state.actionHandler=$.DoubaoActionHandler.alloc.init;
  buildMenu();
  expect(wheel.menus.length===24 && wheel.menus[15].options.length===commands.length+2,"menus");
  expect(resolveBinding({type:"key",key:"p",mods:3},2)[2]===0x120000,"custom shortcut");
  expect(resolveBinding({type:"app",path:"/Applications/Preview.app"},3)[0]==="Preview","app");
  expect(resolveBinding({type:"key",key:"constructor",mods:0},2)===wheelDefaults[2],"invalid key");
  var prefs=$.NSUserDefaults.alloc.initWithSuiteName($.NSUUID.UUID.UUIDString);
  getDefaults=function(){return prefs;};
  try{
    bindSlot(0,{type:"key",key:"k",mods:1});
    bindSlot(15,6);wheel.bindings={};loadExtras(prefs);
    expect(wheelActions[0][1]===40 && wheelActions[15][1]===6,"persist bindings");
    bindSlot(-1);
    expect(wheelActions[0][1]===8 && wheelActions[15][1]===3,"reset");
  }finally{prefs.removeObjectForKey(DEFAULTS_PREFIX+"wheelSlots");}
  state.panel=$.DoubaoFloatingPanel.alloc.initWithContentRectStyleMaskBackingDefer($.NSMakeRect(400,80,246,62),128,$.NSBackingStoreBuffered,false);
  var vf=state.panel.screen.visibleFrame;
  var mid={x:vf.origin.x+vf.size.width/2,y:vf.origin.y+vf.size.height/2};
  var g={index:-1,x:mid.x,y:mid.y};
  function at(x,y){return {x:mid.x+x,y:mid.y+y};}
  var keys=[8,6,48,36,9,53,6,0,"keyboard","shot",36,51,49,7,49,3,"track",36,117,12,"stick","select","quit","fill"];
  try{
    for(var i=0;i<24;i++){
      var r=i<8?80:150;
      var angle=i<16?i*Math.PI/4:(i-16+.5)*Math.PI/4;
      previewWheel(g,at(r*Math.sin(angle),r*Math.cos(angle)));
      expect(g.index===i && wheelActions[i][1]===keys[i],"direction "+i);
    }
    previewWheel(g,mid);expect(g.index===-1,"cancel after selection");
    expect(wheel.win.ignoresMouseEvents && !wheel.win.canBecomeKeyWindow,"focus");
    expect(wheel.win.frame.origin.x>=state.panel.screen.visibleFrame.origin.x,"left edge");
    closeWheel();
    // Exercise all four corners and all four edges using actual AppKit button frames.
    [-1,0,1].forEach(function(sx){[-1,0,1].forEach(function(sy){
      if(!sx && !sy)return;
      var edge={index:-1,x:mid.x+sx*(vf.size.width/2-14),y:mid.y+sy*(vf.size.height/2-14)};
      previewWheel(edge,edge);
      var f=wheel.win.frame,center={x:f.origin.x+f.size.width/2,y:f.origin.y+f.size.height/2};
      expect(Math.hypot(edge.x-center.x,edge.y-center.y)>100,"inset wheel");
      wheel.buttons.forEach(function(button,j){
        var b=button.frame;
        var q={x:f.origin.x+b.origin.x+b.size.width/2,y:f.origin.y+b.origin.y+b.size.height/2};
        previewWheel(edge,q);expect(edge.index===j,"screen hit "+sx+","+sy+" button "+j);
      });
      previewWheel(edge,center);expect(edge.index===-1,"cancel at visible center");
      closeWheel();
    });});
    expect(displayedWheelChoice(0,123,0)===8,"direct hit beats radial hysteresis");
    var launched=0,closed=0,visible=false,originalVisible=visibleSplitBoard,originalLaunch=launchSplitBoard,originalCheck=checkAccessibility;
    state.keysBox=$.NSBox.alloc.initWithFrame($.NSMakeRect(0,0,44,44));
    var half={kCGWindowOwnerPID:42,kCGWindowLayer:25,kCGWindowBounds:{X:8,Y:608,Width:331,Height:316}};
    var right=JSON.parse(JSON.stringify(half));right.kCGWindowBounds.X=1185;
    expect(hasBoardPanels([half,right],42) && !hasBoardPanels([half],42) && !hasBoardPanels([half,right],43),"keyboard panels");
    visibleSplitBoard=function(){return visible?{get terminate(){closed++;visible=false;return true;}}:null;};
    launchSplitBoard=function(){launched++;visible=true;return true;};
    checkAccessibility=function(){throw Error("unexpected TouchPill permission gate");};
    try{
      ["grid","fan"].forEach(function(mode){
        state.padLayout=mode;showShortcuts();
        var c=pad.centers[12],n=Number(pad.window.windowNumber);
        function event(type){return $.NSEvent.mouseEventWithTypeLocationModifierFlagsTimestampWindowNumberContextEventNumberClickCountPressure(
          type,$.NSMakePoint(c.x,c.y),0,100,n,$(),1,1,1);}
        pad.view.mouseDown(event(1));pad.view.mouseUp(event(2));
        expect(!pad.window.isVisible,"keyboard closes "+mode);
      });
      commitWheel({mode:"wheel",index:8,pid:frontPID()});
      expect(launched===2 && closed===1 && visible,"keyboard toggle from both panels and wheel");
      visible=false; // User tapped 收起 on the keyboard.
      openSplitBoard();expect(launched===3 && visible,"reopen after keyboard self-hide");
      openSplitBoard();expect(closed===2 && !visible,"close again");
    }finally{visibleSplitBoard=originalVisible;launchSplitBoard=originalLaunch;checkAccessibility=originalCheck;hidePad();}
    var preset=SIZE_PRESETS[state.sizeKey],overlay=$.DoubaoTouchOverlayView.alloc.initWithFrame($.NSMakeRect(0,0,preset.width,preset.height));
    state.panel.setContentView(overlay);
    function tapEvent(type){return $.NSEvent.mouseEventWithTypeLocationModifierFlagsTimestampWindowNumberContextEventNumberClickCountPressure(
        type,$.NSMakePoint(preset.width-25,25),0,100,Number(state.panel.windowNumber),$(),1,1,1);}
    var oldCommit=commitWheel;
    try{
      commitWheel=function(){throw Error("tap triggered action");};
      overlay.mouseDown(tapEvent(1));expect(!!wheel.gesture,"wheel armed");
      overlay.mouseUp(tapEvent(2));expect(!pad.window.isVisible && !wheel.gesture,"tap leaves panel closed");
    }finally{commitWheel=oldCommit;}
    var oldQuit=quitFront,oldShot=triggerScreenshot,quits=0,shots=0;
    try{
      checkAccessibility=function(){return true;};
      quitFront=function(){quits++;};triggerScreenshot=function(){shots++;};
      function slide(i,ms){commitWheel({mode:"wheel",index:i,pid:frontPID(),since:Date.now()-ms});}
      slide(9,0);slide(22,50);expect(shots===1 && quits===0,"shot and accidental quit");
      slide(22,600);expect(quits===1 && wheelActions[19][2]===0x40000,"quit and ctrl Q");
      slide(16,0);expect(!!pad.track,"track");hidePad();
      ["grid","fan"].forEach(function(layout){
        state.padLayout=layout;
        slide(20,0);
        expect(pad.window.isVisible && pad.layout==="stick" && !pad.selectPID &&
          Object.keys(pad.buttons).join()==="6" && choiceAt(pad.centers[6])===6 && choiceAt({x:0,y:0})===-1,"solo stick "+layout);
        slide(21,0);
        expect(pad.window.isVisible && pad.selectPID===frontPID() && Object.keys(pad.buttons).length===1,"solo selection");
        slide(21,0);expect(!pad.window.isVisible,"repeat to dismiss");
        slide(16,0);expect(pad.track && pad.layout===layout,"track after stick");hidePad();
      });
      expect(commands[16][1]==="system" && commands[26][1]==="none","legacy command IDs");
    }finally{quitFront=oldQuit;triggerScreenshot=oldShot;checkAccessibility=originalCheck;hidePad();}
    fade.last=Date.now()-11000;idleTick();expect(fade.dim,"idle");wakePill();expect(!fade.dim,"wake");
    expect(boardGeometry($.NSMakeRect(0,0,1200,900),true).gap,"landscape");
    expect(boardGeometry($.NSMakeRect(0,0,900,1200),true).gap,"portrait");
    var portrait=boardGeometry($.NSMakeRect(0,0,1016,1493),true,$.NSMakeRect(0,0,1016,1524),84);
    expect(portrait.x===8 && portrait.right===677 && portrait.half===331 &&
      portrait.row===60 && portrait.y===92,"portrait edges and Dock");
    expect(portrait.right-portrait.x-portrait.half===338,"portrait gap");
    expect(!boardGeometry($.NSMakeRect(0,0,1200,900),false).gap,"joined");
    var full=$.NSMakeRect(0,0,1524,1016);
    var hidden=boardGeometry($.NSMakeRect(0,0,1524,985),true,full,84);
    expect(hidden.half===331 && hidden.row===60 && hidden.x===8 && hidden.right+hidden.half===1516 && hidden.y===92,"hidden Dock");
    var shown=boardGeometry($.NSMakeRect(0,78,1524,907),true,full,84);
    expect(shown.y===86,"reserve visible Dock once");
    var offset=boardGeometry($.NSMakeRect(-1524,-100,1524,985),true,$.NSMakeRect(-1524,-100,1524,1016),84);
    expect(offset.x===-1516 && offset.right+offset.half===-8 && offset.y===-8,"screen origin");
    var orig=state.panel.frame.origin.y;
    board.visible=true;layoutBoard();
    var actual=currentBoardGeometry();
    expect(board.panels[0].win.frame.origin.x===actual.x && board.panels[1].win.frame.origin.x===actual.right &&
      board.panels[0].win.frame.origin.y===actual.y && board.panels[1].win.frame.origin.y===actual.y,"actual placement");
    var first=board.panels[0].keys[0];
    expect(Math.abs(first.w-79.6*.8)<.1 && Math.abs(first.box.frame.size.width-73.6*.8)<.1,"80% key width");
    console.log(JSON.stringify(actual));
    expect(state.panel.frame.origin.y>orig,"avoid overlap");
    var sent=[];
    sendToEditor=function(pid,code,flags){sent.push([code,flags]);return true;};
    function gesture(side,key,points,hold){
      var half=board.panels[side],w=half.win;
      var view=w.contentView.subviews.lastObject;
      var k=half.keys.filter(function(x){return x.name===key;})[0];
      var x=k.x+k.w/2,y=k.y+k.h/2;
      expect(boardSide(view)===side && boardHit(side,{x:x,y:y})===k,"hit "+key);
      function event(type,dx,dy,t){
        return $.NSEvent.mouseEventWithTypeLocationModifierFlagsTimestampWindowNumberContextEventNumberClickCountPressure(
          type,$.NSMakePoint(x+dx,y+dy),0,100+t,Number(w.windowNumber),$(),1,1,1);
      }
      view.mouseDown(event(1,0,0,0));
      points.forEach(function(p){view.mouseDragged(event(6,p[0],p[1],p[2]));});
      if(hold)hold();
      var last=points.length?points[points.length-1]:[0,0,.05];
      view.mouseUp(event(2,last[0],last[1],last[2]+.01));
    }
    gesture(0,"⇧",[]);gesture(1,"p",[]);gesture(0,"a",[]);
    gesture(1,"空格",[]);gesture(0,"空格",[[29,0,.38],[29,25,.41],[15,25,.43],[15,1,.46]]);
    expect(JSON.stringify(sent)==="[[35,131072],[0,0],[49,0],[124,0],[124,0],[126,0],[123,0],[125,0]]","input "+JSON.stringify(sent));
    sent=[];gesture(1,"空格",[[0,-25,.36]]);
    expect(JSON.stringify(sent)==="[[125,0]]","right space drag");
    // Exercise an actual AppKit timer without posting destructive keys.
    contactIsDown=function(){return true;};
    releaseCount=function(){return 1;};
    sent=[];gesture(1,"⌫",[]);
    expect(JSON.stringify(sent)==="[[51,0]]","single delete");
    sent=[];var repeats=0;
    function wait(seconds){$.NSRunLoop.mainRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(seconds));}
    gesture(1,"⌫",[],function(){
      wait(.20);expect(!sent.length,"premature delete");
      wait(.53);repeats=sent.length;
      expect(repeats>=2 && sent.every(function(a){return a[0]===51 && !a[1];}),"repeat "+repeats);
    });
    wait(.15);expect(sent.length===repeats,"extra deletion after release");
    sent=[];gesture(1,"⌫",[[-100,0,.1],[0,0,.2]],function(){expect(!board.press,"drag out");});
    expect(!sent.length,"cancelled delete");
    gesture(1,"⌫",[],function(){board.press.pid=-1;board.press.timer.fire;});
    expect(!sent.length,"focus change");
    gesture(0,"⌘",[]);gesture(1,"⌫",[],function(){expect(!board.press.timer,"modified repeat");});
    expect(JSON.stringify(sent)==="[[51,1048576]]","modified single delete");
    var wheelKeys=[],upCount=1;
    var originalFront=frontPID,editorPID=frontPID();
    frontPID=function(){return editorPID;};
    sendWheelKey=function(pid,a){wheelKeys.push(a[1]);};
    checkAccessibility=function(){return true;};
    releaseCount=function(){return upCount;};
    function startHold(){
      var h=wheel.gesture={mode:"wheel",index:-1,x:mid.x,y:mid.y,pid:frontPID()};
      previewWheel(h,at(105,-105));
      expect(h.index===11 && h.deleteTimer,"arm backspace");
      return h;
    }
    var h=startHold();closeWheel();commitWheel(h);
    expect(wheelKeys.join()==="51","quick wheel backspace");
    wheelKeys=[];h=startHold();wait(.20);expect(!wheelKeys.length,"wheel delay");
    wait(.54);var n=wheelKeys.length;
    expect(n>=2 && wheelKeys.every(function(k){return k===51;}),"wheel repeat");
    closeWheel();commitWheel(h);wait(.15);
    expect(wheelKeys.length===n && !h.deleteTimer,"wheel release stops without extra key");
    h=startHold();h.deleteTimer.fire;previewWheel(h,at(0,-150));closeWheel();commitWheel(h);
    expect(h.mode==="cancel" && wheelKeys.length===n+1 && !h.deleteTimer,"drag off cancels adjacent key");
    h=startHold();previewWheel(h,mid);expect(!h.deleteTimer,"early drag out");closeWheel();
    h=startHold();upCount++;h.deleteTimer.fire;expect(h.mode==="cancel","lost release");closeWheel();
    h=startHold();editorPID++;h.deleteTimer.fire;expect(h.mode==="cancel","wheel focus change");closeWheel();
    h=startHold();h.since-=12000;h.deleteTimer.fire;expect(h.mode==="cancel","wheel timeout");closeWheel();
    expect(wheelKeys.length===n+1 && !wheelDeleteAction(["",51,0x100000]) && wheelDeleteAction(forwardDelete),"only plain delete");
    frontPID=originalFront;
    gesture(1,"收起",[]);
    expect(!board.visible && state.panel.frame.origin.y===orig,"restore capsule");
  }finally{closeWheel();closeBoard();}
  return "Wheel, menu, idle, keyboard, hold-delete, cursor and position tests passed";
}
