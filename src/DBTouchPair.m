#import <AppKit/AppKit.h>
#import <IOKit/hid/IOHIDManager.h>
#include <math.h>

// Multi-touch digitizer report: report 3, ten 6-byte finger slots, contact count at the end.
// Coordinates exist only in this state machine during a touch.
typedef struct {double x,y; unsigned id;} Finger;
typedef struct {int n; double start; Finger a[2];} Tap;
static double dist(Finger a,Finger b){return hypot(a.x-b.x,a.y-b.y);}
static int decode(const uint8_t *p,CFIndex len,uint32_t report,NSSize size,Finger out[2]){
 if(len==62 && p[0]==3){p++;len--;}
 if(len!=61 || (report!=0 && report!=3))return -1;
 int n=0;
 for(int i=0;i<10;i++,p+=6){
  if(!(p[0]&1))continue;
  if(n==2)return 3;
  out[n++]=(Finger){(p[2]+256*p[3])*size.width/32767.,(p[4]+256*p[5])*size.height/32767.,p[1]};
 }
 return n;
}
// 1 suppress the emulated mouse; 2 both up; 3 cancel.
static int updateTap(Tap *t,Finger *p,int n,double now,NSRect area){
 if(n<0)return 0;
 int before=t->n;
 if(n==0){
  int r=before==2?(now-t->start<=.65?2:3):0;
  *t=(Tap){0};return r;
 }
 if(before<0)return 0;
 if(!before)t->start=now;
 bool bad=n>2||now-t->start>.65;
 for(int i=0;i<n&&!bad;i++){
  if(!NSPointInRect(NSMakePoint(p[i].x,p[i].y),area))bad=true;
  if(before==2&&fmin(dist(p[i],t->a[0]),dist(p[i],t->a[1]))>22)bad=true;
 }
 if(before==1&&n==1&&dist(t->a[0],p[0])>18)bad=true;
 if(before<2&&n==2&&(now-t->start>.28||dist(p[0],p[1])<6||
    (before==1&&fmin(dist(t->a[0],p[0]),dist(t->a[0],p[1]))>22)))bad=true;
 if(bad){*t=(Tap){.n=-1};return before==2?3:0;}
 if(n==2&&before<2){t->n=2;t->a[0]=p[0];t->a[1]=p[1];return 1;}
 if(before==0){t->n=1;t->a[0]=p[0];}
 return 0;
}
#ifndef TEST_PAIR
@interface DBTouchPair : NSObject {
 @public IOHIDManagerRef manager; Tap tap; NSRect area; NSSize size; pid_t owner;
 __weak NSWindow *win;
}
- (int)startForWindow:(NSWindow*)window;
- (void)updateArea;
- (void)stop;
@end
static void receive(void *ctx,IOReturn result,void *sender,IOHIDReportType type,
 uint32_t reportID,uint8_t *bytes,CFIndex len){
 if(result!=kIOReturnSuccess||type!=kIOHIDReportTypeInput)return;
 @autoreleasepool {
 DBTouchPair *b=(__bridge DBTouchPair*)ctx;
 if(!b->manager)return;
 Finger fingers[2];
 int n=decode(bytes,len,reportID,b->size,fingers);
 if(n<0)return;
 if(!b->tap.n&&n>0)b->owner=NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
 int stage=updateTap(&b->tap,fingers,n,NSProcessInfo.processInfo.systemUptime,b->area);
 if(!stage)return;
 pid_t pid=b->owner;
 dispatch_async(dispatch_get_main_queue(),^{
  if(!b->manager)return;
  [[NSNotificationCenter defaultCenter] postNotificationName:@"DBPadPair114" object:b userInfo:@{@"step":@(stage),@"owner":@(pid)}];
 });
 }
}
@implementation DBTouchPair
- (void)updateArea{
 NSWindow *window=win;
 if(!window)return;
 NSScreen *screen=window.screen;
 if(!screen)return;
 size=screen.frame.size;
 NSRect f=window.frame;
 area=NSMakeRect(NSMinX(f)-NSMinX(screen.frame)+10,NSMaxY(screen.frame)-NSMaxY(f)+50,NSWidth(f)-20,NSHeight(f)-60);
}
- (void)onWindowChanged:(NSNotification*)note{
 [self updateArea];
}
- (int)openMatching:(NSDictionary*)match{
 manager=IOHIDManagerCreate(kCFAllocatorDefault,kIOHIDOptionsTypeNone);
 if(!manager)return -2;
 IOHIDManagerSetDeviceMatching(manager,(__bridge CFDictionaryRef)match);
 IOHIDManagerRegisterInputReportCallback(manager,receive,(__bridge void*)self);
 IOHIDManagerScheduleWithRunLoop(manager,CFRunLoopGetMain(),kCFRunLoopCommonModes);
 IOReturn result=IOHIDManagerOpen(manager,kIOHIDOptionsTypeNone);
 if(result!=kIOReturnSuccess){[self closeManager];return (int)result;}
 NSSet *devices=CFBridgingRelease(IOHIDManagerCopyDevices(manager));
 if(!devices.count){[self closeManager];return -3;}
 return 1;
}
- (void)closeManager{
 if(manager){
  IOHIDManagerUnscheduleFromRunLoop(manager,CFRunLoopGetMain(),kCFRunLoopCommonModes);
  IOHIDManagerClose(manager,kIOHIDOptionsTypeNone);CFRelease(manager);manager=NULL;
 }
}
- (int)startForWindow:(NSWindow*)window{
 [self stop];
 if(!window||!window.screen)return -1;
 win=window;
 [self updateArea];
 NSNotificationCenter *nc=[NSNotificationCenter defaultCenter];
 [nc addObserver:self selector:@selector(onWindowChanged:) name:NSWindowDidMoveNotification object:window];
 [nc addObserver:self selector:@selector(onWindowChanged:) name:NSWindowDidResizeNotification object:window];
 [nc addObserver:self selector:@selector(onWindowChanged:) name:NSWindowDidChangeScreenNotification object:window];
 int r=[self openMatching:@{@"PrimaryUsagePage":@13,@"PrimaryUsage":@4,@"Product":@"Offline touch digitizer"}];
 if(r==-3)r=[self openMatching:@{@"PrimaryUsagePage":@13,@"PrimaryUsage":@4}];
 if(r!=1){[self stop];return r;}
 return 1;
}
- (void)stop{
 [[NSNotificationCenter defaultCenter] removeObserver:self];
 [self closeManager];
 win=nil;
 tap=(Tap){0};
}
@end
#else
#include <assert.h>
int main(){
 uint8_t r[62]={3,3,2,0,64,0,64,3,3,0,70,0,65};
 NSSize sz=NSMakeSize(1524,1016); NSRect a=NSMakeRect(650,450,300,175);
 Finger p[2]; Tap t={0};
 assert(decode(r,62,3,sz,p)==2);
 assert(decode(r+1,61,3,sz,p)==2);
 assert(decode(r,60,3,sz,p)==-1);
 assert(updateTap(&t,p,1,1,a)==0);
 assert(updateTap(&t,p,2,1.08,a)==1);
 assert(updateTap(&t,p+1,1,1.12,a)==0);
 assert(updateTap(&t,p,0,1.16,a)==2);
 assert(updateTap(&t,p,0,1.17,a)==0);
 assert(updateTap(&t,p,2,2,a)==1);
 assert(updateTap(&t,p,0,2.2,a)==2);
 assert(updateTap(&t,p,2,3,a)==1);
 assert(updateTap(&t,p,3,3.1,a)==3);
 assert(updateTap(&t,p,0,3.2,a)==0);
 assert(updateTap(&t,p,1,4,a)==0);
 assert(updateTap(&t,p,0,4.1,a)==0);
 assert(updateTap(&t,p,2,5,a)==1);
 assert(updateTap(&t,p,0,5.8,a)==3);
 assert(updateTap(&t,p,2,6,a)==1);
 p[1].y+=30;assert(updateTap(&t,p,2,6.1,a)==3);
 assert(updateTap(&t,p,0,6.2,a)==0);
 p[1].y=200;assert(updateTap(&t,p,2,7,a)==0);
 assert(updateTap(&t,p,0,7.1,a)==0);
 puts("two contacts, report formats, staggered release, movement, holds and rejection passed");
}
#endif
